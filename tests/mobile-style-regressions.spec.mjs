#!/usr/bin/env node
// #5383 + #5385 mobile style regressions — geometry spec (390x844, real web tree).
//
// Pins two author-reported regressions:
//   A. uicard single-series bar chart: every value label sits above its own bar,
//      value labels never intersect each other and never cover a y-axis tick;
//      y-axis ticks keep distinct heights (they used to stack at the plot origin
//      because the markdown sanitizer drops left/top from <span style>).
//   B. Delegate status card + message-list rows: long title / project / phase /
//      model and long conversation name / preview stay single-line (nowrap +
//      overflow hidden + ellipsis), so a long text never wraps and grows the card
//      or the row. Covers .nf-dc-name/.nf-dc-proj/.nf-dc-phase/.nf-dc-model,
//      .bot-conv-name/.bot-conv-sub and the friend/group .fm-row-name/.fm-conv-summary.
//
// Standalone script (own browser, own PASS/FAIL, no @playwright/test surface)
// using the shared visual-harness route-from-disk session (zero ports).
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

let checks = 0;
function ok(name, cond, detail) {
  if (!cond) {
    console.error(`FAIL ${name} :: ${detail}`);
    throw new Error(name);
  }
  checks++;
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

const overlap = (a, b) => !(a.right <= b.x + 0.1 || b.right <= a.x + 0.1 || a.bottom <= b.y + 0.1 || b.bottom <= a.y + 0.1);

const ChartSpec = {
  type: 'chart',
  kind: 'bar',
  title: '≤20 MeV 中子有效剂量份额',
  labels: ['GCR', 'SEP2000', 'SEP1972'],
  values: [83.8, 79.53, 49.98],
  unit: '%',
};

const LineSpec = {
  type: 'chart',
  kind: 'line',
  title: '单系列折线',
  labels: ['a', 'b', 'c', 'd'],
  values: [10, 22, 18, 30],
};

async function measureChart(page, spec) {
  return page.evaluate(async (s) => {
    const { renderMarkdownWithMath } = await import('/js/utils.js');
    const host = document.createElement('div');
    host.id = 'spec-chart-host';
    host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;width:358px;padding:8px;box-sizing:border-box;';
    host.innerHTML = renderMarkdownWithMath('```uicard\n' + JSON.stringify(s) + '\n```');
    document.body.appendChild(host);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    };
    const card = host.querySelector('.nf-uicard');
    const vlabels = [...host.querySelectorAll('.nf-chart-vlabel')].map((el) => ({
      txt: el.textContent, tag: el.tagName.toLowerCase(), ...rect(el),
    }));
    const yticks = [...host.querySelectorAll('.nf-chart-ytick')].map((el) => ({
      txt: el.textContent, tag: el.tagName.toLowerCase(), ...rect(el),
    }));
    const bars = [...host.querySelectorAll('rect.nf-chart-bar')].map((el) => rect(el));
    const dots = [...host.querySelectorAll('.nf-chart-dot')].map((el) => ({
      tag: el.tagName.toLowerCase(), ...rect(el),
    }));
    const cardRect = card ? rect(card) : null;
    host.remove();
    return { cardRect, vlabels, yticks, bars, dots };
  }, spec);
}

async function measureDelegate(page) {
  return page.evaluate(async () => {
    const LONG_NAME = 'modes-stage-超长状态卡标题用于验证390宽度下单行省略不折成两行不撑高卡片';
    const LONG_PROJ = 'clyc-usb-example-very-long-project-name';
    const LONG_PHASE = '接续任务 #5335（源谱修复复核）与 #5324（中子对标图正式版），这是一段足够长的状态描述文字，用来验证手机端 delegate 状态卡在 390 宽度下只占一行并给省略号，而不会折成八九行把卡片撑高。';
    const LONG_MODEL = 'glm-5.4-super-long-model-reference-name';
    const host = document.createElement('div');
    host.id = 'spec-delegate-host';
    host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;width:358px;padding:16px;box-sizing:border-box;';
    host.innerHTML =
      '<div class="row card-content nf-delegate-card-row"><div>' +
        '<div class="nf-delegate-card" role="button" tabindex="0" data-delegate-id="spec-delegate" data-status="running">' +
          '<div class="nf-dc-top">' +
            '<span class="nf-dc-dot" aria-hidden="true"></span>' +
            '<span class="nf-dc-name"></span>' +
            '<span class="nf-dc-proj"></span>' +
            '<span class="nf-dc-status">运行中</span>' +
            '<span class="nf-dc-chevron" aria-hidden="true">›</span>' +
          '</div>' +
          '<div class="nf-dc-sub">' +
            '<span class="nf-dc-phase"></span>' +
            '<span class="nf-dc-elapsed">2h 55m</span>' +
          '</div>' +
          '<div class="nf-dc-meta">' +
            '<span class="nf-dc-model"></span>' +
            '<span class="nf-dc-meta-right"><span class="nf-dc-diff"><span class="nf-dc-diff-add">+123</span><span class="nf-dc-diff-del">-45</span></span><span class="nf-dc-tokens">165k tok</span></span>' +
          '</div>' +
        '</div>' +
      '</div></div>';
    host.querySelector('.nf-dc-name').textContent = LONG_NAME;
    host.querySelector('.nf-dc-proj').textContent = LONG_PROJ;
    host.querySelector('.nf-dc-phase').textContent = LONG_PHASE;
    host.querySelector('.nf-dc-phase').title = LONG_PHASE;
    host.querySelector('.nf-dc-model').textContent = LONG_MODEL;
    host.querySelector('.nf-dc-model').title = LONG_MODEL;
    document.body.appendChild(host);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const card = host.querySelector('.nf-delegate-card');
    const cardRect = card.getBoundingClientRect();
    const measure = (sel) => {
      const el = card.querySelector(sel);
      if (!el) return { sel, missing: true };
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        sel,
        w: +r.width.toFixed(2),
        h: +r.height.toFixed(2),
        right: +r.right.toFixed(2),
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        lineHeight: parseFloat(cs.lineHeight),
        ws: cs.whiteSpace,
        to: cs.textOverflow,
        ovx: cs.overflowX,
        ovy: cs.overflowY,
        rects: el.getClientRects().length,
      };
    };
    const parts = ['.nf-dc-name', '.nf-dc-proj', '.nf-dc-phase', '.nf-dc-model'].map(measure);
    const out = {
      card: {
        w: +cardRect.width.toFixed(2),
        h: +cardRect.height.toFixed(2),
        right: +cardRect.right.toFixed(2),
        clientWidth: card.clientWidth,
        scrollWidth: card.scrollWidth,
      },
      parts,
      viewportWidth: window.innerWidth,
    };
    host.remove();
    return out;
  });
}

async function measureRows(page) {
  return page.evaluate(() => {
    const pick = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        txt: el.textContent,
        w: +r.width.toFixed(2),
        h: +r.height.toFixed(2),
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        lineHeight: parseFloat(cs.lineHeight),
        ws: cs.whiteSpace,
        to: cs.textOverflow,
        ovx: cs.overflowX,
        ovy: cs.overflowY,
        rects: el.getClientRects().length,
      };
    };
    return [...document.querySelectorAll('#fm-conversations .fm-conv-row')].map((row) => ({
      kind: row.dataset.sessionKind || (row.dataset.group === '1' ? 'group' : (row.dataset.device === '1' ? 'device' : 'friend')),
      name: pick(row.querySelector('.bot-conv-name, .fm-row-name')),
      sub: pick(row.querySelector('.bot-conv-sub, .fm-conv-summary')),
    }));
  });
}

function assertSingleLine(label, cell, { requireTruncated = true } = {}) {
  ok(`${label}: exists`, !!cell && !cell.missing, JSON.stringify(cell));
  ok(`${label}: white-space nowrap`, cell.ws === 'nowrap', `ws=${cell.ws}`);
  ok(`${label}: text-overflow ellipsis`, cell.to === 'ellipsis', `to=${cell.to}`);
  ok(`${label}: overflow hidden (x/y)`, cell.ovx === 'hidden' && cell.ovy === 'hidden', `ovx=${cell.ovx} ovy=${cell.ovy}`);
  ok(`${label}: single line box`, cell.rects === 1 && cell.h <= cell.lineHeight * 1.6,
    `rects=${cell.rects} h=${cell.h} lh=${cell.lineHeight}`);
  if (requireTruncated) {
    ok(`${label}: long text truncates instead of wrapping`, cell.scrollWidth > cell.clientWidth + 1,
      `scroll=${cell.scrollWidth} client=${cell.clientWidth}`);
  }
}

const OPEN_CONFIG = { llm: { providers: {} }, features: { friends: true, bot: true } };
const BOT_PATTERN = ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'];
const LONG_BOT_NAME = 'PsCube超长名称用于验证窄屏390px优雅省略不挤压时间与徽标';
const LONG_PREVIEW = '这是一条很长的消息预览用于验证手机端消息列表在390宽度下单行省略不折行撑高也不挤出时间戳';
const LONG_FRIEND_NAME = 'puerhile超长好友名称用于验证消息列表单行省略不折行';
const LONG_GROUP_TITLE = 'nebflow超长群聊名称用于验证手机消息列表单行省略不折行不挤出时间';
const LONG_GROUP_PREVIEW = '这是一条很长的群聊最后消息预览用于验证移动端消息列表在390宽度下不折行撑高而保持单行省略显示';

const BOTS = [
  {
    id: 'b1',
    name: 'Spider',
    avatar: { color: '#ef4444', pattern: BOT_PATTERN },
    intro: '多节点调度与巡检助手',
    plugins: [],
    modelRef: null,
    sessionId: 'bot-sess-b1',
    createdAt: 1764620000000,
    updatedAt: 1764620000000,
  },
  {
    id: 'b2',
    name: LONG_BOT_NAME,
    avatar: { color: '#ec4899', pattern: BOT_PATTERN },
    intro: '绘图与实验助手',
    plugins: [],
    modelRef: null,
    sessionId: 'bot-sess-b2',
    createdAt: 1764615000000,
    updatedAt: 1764615000000,
  },
];

const FRIEND1 = { userId: 'u-1', neblinkId: 'f1', name: LONG_FRIEND_NAME, avatarUrl: '', remark: null, since: '2026-12-01T00:00:00Z' };
const FRIEND2 = { userId: 'u-2', neblinkId: 'f2', name: 'RouRou', avatarUrl: '', remark: null, since: '2026-12-01T00:00:00Z' };

const SESSIONS = [
  { id: 'main-1', name: 'Nebula', agentName: 'Nebula' },
  {
    id: 'bot-sess-b1',
    name: 'Spider',
    sessionKind: 'bot',
    lastPreview: '三路刚回执，结果同步给你（手机端实测已通过）',
    lastMessageAt: 1764620000000,
  },
  {
    id: 'temp-1',
    name: '可用工具介绍',
    sessionKind: 'temp',
    lastPreview: '**结论**：更新链本身是热的——`hot-swap` 即生效；| 类别 | 工具 |',
    lastMessageAt: 1764618000000,
  },
  {
    id: 'bot-sess-b2',
    name: LONG_BOT_NAME,
    sessionKind: 'bot',
    lastPreview: LONG_PREVIEW,
    lastMessageAt: 1764615000000,
  },
];

const API_STUBS = {
  '/api/neblink/status': {
    body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] },
  },
  '/api/conversations': {
    body: [
      {
        conversationId: 'c1',
        friend: FRIEND1,
        lastMessage: { id: 9, senderId: 'u-1', kind: 'text', body: LONG_GROUP_PREVIEW, createdAt: '2026-12-06T06:30:00Z' },
        unreadCount: 0,
      },
      {
        conversationId: 'g1',
        kind: 'group',
        title: LONG_GROUP_TITLE,
        memberCount: 6,
        lastMessage: { id: 10, senderId: 'u-2', kind: 'text', body: LONG_GROUP_PREVIEW, createdAt: '2026-12-06T06:20:00Z' },
        unreadCount: 2,
      },
    ],
  },
  '/api/friends': { body: { friends: [FRIEND1, FRIEND2], incoming: [], outgoing: [] } },
  '/api/groups': { body: [] },
  '/api/groups/invites': { body: { incoming: [] } },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
  '/api/models': { body: { models: [] } },
  '/api/bots': { body: { bots: BOTS } },
};

async function main() {
  const loaded = loadPlaywright();
  const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
  try {
    const s = await createSession(browser, {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      colorScheme: 'dark',
      locale: 'zh-CN',
      isMobile: true,
      hasTouch: true,
      apiStubs: API_STUBS,
    });
    try {
      await s.boot({ sessionId: 'main-1', sessions: SESSIONS, config: OPEN_CONFIG, messages: [] });
      await s.frame({ type: 'sessionList', sessionId: 'main-1', activeId: 'main-1', folders: [], sessions: SESSIONS });
      await settle(s.page, 300);

      // ── A. uicard single-series bar chart geometry ─────────────────────────
      const bar = await measureChart(s.page, ChartSpec);
      ok('chart: uicard rendered', !!bar.cardRect, JSON.stringify(bar.cardRect));
      ok('chart: 3 bars, 3 value labels, >=3 y ticks',
        bar.bars.length === 3 && bar.vlabels.length === 3 && bar.yticks.length >= 3,
        `bars=${bar.bars.length} vlabels=${bar.vlabels.length} yticks=${bar.yticks.length}`);
      ok('chart: positioned marks are divs (sanitizer keeps left/top)',
        bar.vlabels.every((v) => v.tag === 'div') && bar.yticks.every((y) => y.tag === 'div'),
        `vlabelTags=${bar.vlabels.map((v) => v.tag)} ytickTags=${bar.yticks.map((y) => y.tag)}`);

      for (let i = 0; i < bar.vlabels.length; i++) {
        const lbl = bar.vlabels[i];
        const b = bar.bars[i];
        const cx = lbl.x + lbl.w / 2;
        const overlapW = Math.max(0, Math.min(lbl.right, b.right) - Math.max(lbl.x, b.x));
        ok(`chart: vlabel[${i}] ${lbl.txt} sits above its own bar`,
          cx >= b.x && cx <= b.right && overlapW >= lbl.w * 0.5 && lbl.bottom <= b.y + 0.5,
          `lbl=[${lbl.x.toFixed(1)}..${lbl.right.toFixed(1)}] cy=${lbl.bottom.toFixed(1)} bar=[${b.x.toFixed(1)}..${b.right.toFixed(1)}] top=${b.y.toFixed(1)}`);
      }
      for (let i = 0; i < bar.vlabels.length; i++) {
        for (let j = i + 1; j < bar.vlabels.length; j++) {
          ok(`chart: vlabel[${i}] and vlabel[${j}] do not intersect`, !overlap(bar.vlabels[i], bar.vlabels[j]),
            `${bar.vlabels[i].txt}@${bar.vlabels[i].x.toFixed(1)},${bar.vlabels[i].y.toFixed(1)} vs ${bar.vlabels[j].txt}@${bar.vlabels[j].x.toFixed(1)},${bar.vlabels[j].y.toFixed(1)}`);
        }
      }
      for (const v of bar.vlabels) {
        for (const t of bar.yticks) {
          ok(`chart: vlabel ${v.txt} does not cover y tick ${t.txt}`, !overlap(v, t),
            `v=[${v.x.toFixed(1)},${v.y.toFixed(1)},${v.w.toFixed(1)},${v.h.toFixed(1)}] t=[${t.x.toFixed(1)},${t.y.toFixed(1)},${t.w.toFixed(1)},${t.h.toFixed(1)}]`);
        }
      }
      for (let i = 0; i < bar.yticks.length; i++) {
        for (let j = i + 1; j < bar.yticks.length; j++) {
          ok(`chart: ytick[${i}] ${bar.yticks[i].txt} and ytick[${j}] ${bar.yticks[j].txt} do not intersect`, !overlap(bar.yticks[i], bar.yticks[j]),
            `${bar.yticks[i].y.toFixed(1)} vs ${bar.yticks[j].y.toFixed(1)}`);
        }
      }
      ok('chart: y ticks occupy distinct heights',
        new Set(bar.yticks.map((t) => Math.round((t.y + t.h / 2) * 2) / 2)).size === bar.yticks.length,
        JSON.stringify(bar.yticks.map((t) => +((t.y + t.h / 2).toFixed(1)))));
      ok('chart: all labels and bars stay inside the card horizontally',
        bar.vlabels.every((v) => v.x >= bar.cardRect.x - 1 && v.right <= bar.cardRect.right + 1),
        `card=[${bar.cardRect.x.toFixed(1)}..${bar.cardRect.right.toFixed(1)}] labels=${JSON.stringify(bar.vlabels.map((v) => [v.x.toFixed(1), v.right.toFixed(1)]))}`);

      // Single-series line chart dots are positioned marks too: they must not stack.
      const line = await measureChart(s.page, LineSpec);
      ok('line chart: 4 dots are divs at 4 distinct positions',
        line.dots.length === 4 && line.dots.every((d) => d.tag === 'div')
          && new Set(line.dots.map((d) => Math.round(d.x))).size === 4,
        JSON.stringify(line.dots.map((d) => [d.tag, +d.x.toFixed(1), +d.y.toFixed(1)])));

      // ── B1. Delegate status card: long fields stay on one line ─────────────
      const del = await measureDelegate(s.page);
      ok('delegate: card fits 390 viewport without horizontal overflow',
        del.card.w <= 358 && del.card.right <= del.viewportWidth && del.card.scrollWidth <= del.card.clientWidth + 1,
        JSON.stringify(del.card));
      ok('delegate: card height is single-line compact (no wrap-inflated card)', del.card.h < 110,
        `cardH=${del.card.h}`);
      for (const p of del.parts) assertSingleLine(`delegate ${p.sel}`, p);

      // ── B2. Message list rows: long names/previews stay on one line ─────────
      await s.page.evaluate(async () => (await import('/js/mobile/navController.js')).navigateTo('messages'));
      await s.page.waitForFunction(() => document.querySelectorAll('#fm-conversations .fm-conv-row').length >= 5, null, { timeout: 15000 });
      await settle(s.page, 400);
      const rows = await measureRows(s.page);
      ok('messages: list rendered >=5 rows', rows.length >= 5, `rows=${rows.length}`);

      const longBot = rows.find((r) => r.name && r.name.txt.includes(LONG_BOT_NAME.slice(0, 8)));
      ok('messages: long bot row found', !!longBot, JSON.stringify(rows.map((r) => r.name?.txt)));
      assertSingleLine('messages bot .bot-conv-name', longBot.name);
      assertSingleLine('messages bot .bot-conv-sub', longBot.sub);

      const longFriend = rows.find((r) => r.kind === 'friend' && r.name && r.name.txt.includes('超长好友名称'));
      ok('messages: long friend row found', !!longFriend, JSON.stringify(rows.map((r) => [r.kind, r.name?.txt])));
      assertSingleLine('messages friend .fm-row-name', longFriend.name);
      assertSingleLine('messages friend .fm-conv-summary', longFriend.sub);

      const longGroup = rows.find((r) => r.kind === 'group' && r.name && r.name.txt.includes('超长群聊名称'));
      ok('messages: long group row found', !!longGroup, JSON.stringify(rows.map((r) => [r.kind, r.name?.txt])));
      assertSingleLine('messages group .fm-row-name', longGroup.name);
      assertSingleLine('messages group .fm-conv-summary', longGroup.sub);

      ok('page: zero JS errors', s.errors.length === 0, s.errors.join('; '));
    } finally {
      await s.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\nALL CHECKS PASSED (${checks} assertions)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
