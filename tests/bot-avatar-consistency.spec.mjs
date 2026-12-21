#!/usr/bin/env node
// bot-avatar-consistency.spec.mjs — Bot 头像一致性闸（2026-12-21 报障统一批）。
//
// 作者报障：① 消息列表行的 bot 像素头像与会话里的对不上；② 历史里同屏出现好几种 bot 头像大小。
// 根因（本批修复）：
//   ① `updateBotSessionRowInPlace` 就地更新行时从不重建头像节点 —— Bot 换形象后列表行停在
//      旧 `?v=` 旧图，会话头经 `setCachedBots → syncMainSessionChrome` 已换新图；
//      行首建时 bots 缓存未就绪落下的身份标识回落同样永不修复。
//   ② 行内头像档 14/16/18/20 多档并存 + chat.css 把 SVG 腿钳在 16px（img 腿 inline 赢）
//      —— 同一面里「有上传图/静态形象的 bot」与「只有身份标识的 bot」大小不一。
// 判据（真 Chromium + 真实 app + API 桩；零端口、零生产数据）：
//   A1 列表行头像签名重建：bots 换版（v1000→v2000）后经真实传播链
//      （setCachedBots → BOT_CACHE_UPDATED → renderList → updateBotSessionRowInPlace），
//      行节点不重建（同一 DOM 节点）而行内头像 URL 换新 `?v=2000`；
//   A2 会话头同图：header 头像 URL 与行头像 URL 同版本（修前基线此处必红 = 报障现场）；
//   B1 行内统一档：@ 芯片角色头像 img 腿 vs SVG 身份标识腿同面同尺寸（修前基线 18 vs 16 必红）；
//   B2 代发 footer 胶囊默认档 = 16（行内统一档；修前基线 14 必红）；
//   B3 消息行头像槽 = `--bot-avatar-msg`（28px），槽内解析器节点同宽；
//   C1 node 侧契约：令牌/JS 常量镜像 + 就地重建腿接线存在（对旧基线跑行为对照时跳过）。
//
// Run: node tests/bot-avatar-consistency.spec.mjs
// 环境变量：EVIDENCE_DIR（截图输出目录）、TREE_TAG（截图文件名标签）、
//           AVATAR_CONTRACT_SKIP=1（对旧基线跑行为对照时跳过 C1）。
// 退出码：0 = 绿；1 = 红。
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser, createSession, settle, webRoot } from '../scripts/lib/visual-harness.mjs';

const WEB = webRoot();
const TREE_TAG = process.env.TREE_TAG || 'tree';
const EVIDENCE_DIR = process.env.EVIDENCE_DIR
  ? resolve(process.env.EVIDENCE_DIR)
  : resolve(dirname(fileURLToPath(import.meta.url)), '../.stand/tmp/bot-avatar-consistency-evidence');
mkdirSync(EVIDENCE_DIR, { recursive: true });

let checks = 0;
const failures = [];
function ok(name, cond, detail = '') {
  checks++;
  if (!cond) {
    failures.push(name);
    console.error(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
    return;
  }
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

/* ── C1：node 侧契约（对旧基线跑行为对照时跳过） ──────────────────────────── */

function contractAsserts() {
  if (process.env.AVATAR_CONTRACT_SKIP === '1') {
    console.log('SKIP C1（AVATAR_CONTRACT_SKIP=1，旧基线行为对照）');
    return;
  }
  const read = (p) => readFileSync(resolve(WEB, p), 'utf8');
  const resolver = read('js/botAvatar.js');
  ok('C1 resolver exports AVATAR_SIZE_MESSAGE_ROW=28', /export const AVATAR_SIZE_MESSAGE_ROW = 28;/.test(resolver));
  ok('C1 resolver exports AVATAR_SIZE_INLINE=16', /export const AVATAR_SIZE_INLINE = 16;/.test(resolver));

  const designSystem = read('css/design-system.css');
  ok('C1 design-system tokens --bot-avatar-msg: 28px', /--bot-avatar-msg:\s*28px/.test(designSystem));
  ok('C1 design-system tokens --bot-avatar-pill: 16px', /--bot-avatar-pill:\s*16px/.test(designSystem));

  const friends = read('css/friends.css');
  ok('C1 .fm-msg-avatar width consumes --bot-avatar-msg', /\.fm-msg-avatar\s*\{[^}]*width:\s*var\(--bot-avatar-msg\)/.test(friends));

  const chat = read('css/chat.css');
  ok('C1 .bot-mention-avatar-* clamp consumes --bot-avatar-pill', /bot-mention-avatar-img,\s*\n\.bot-mention-avatar-svg,\s*\n\.bot-mention-avatar-fallback\s*\{[^}]*width:\s*var\(--bot-avatar-pill\)/.test(chat));

  const messages = read('js/messages.js');
  ok('C1 sessionRow writes botAvatarSig signature', /dataset\.botAvatarSig = botRowAvatarSignature\(botMatch\)/.test(messages));
  ok('C1 in-place leg rebuilds avatar node (signature + builder + replaceWith)',
    /const sig = botRowAvatarSignature\(botMatch\);/.test(messages)
    && /const nextAvatar = buildBotSessionRowAvatarNode\(s, botMatch\);/.test(messages)
    && /prevAvatar\.replaceWith\(nextAvatar\)/.test(messages));
  ok('C1 footer pill uses AVATAR_SIZE_INLINE (no stray 14)', !/\bsize: 14,/.test(messages));
  ok('C1 group @ dropdown uses AVATAR_SIZE_INLINE (no stray 20)', !/createBotMentionAvatarElement\(raw, 20\)/.test(messages));

  const botComplete = read('js/botComplete.js');
  ok('C1 mention avatar defaults unified (no 18 default)', !/size = 18\)/.test(botComplete));

  const chips = read('js/composerBotChips.js');
  ok('C1 composer chips use AVATAR_SIZE_INLINE (no stray 18)', !/MentionAvatarElement\([^)]*, 18\)/.test(chips));

  const entity = read('js/components/entityAvatar.js');
  ok('C1 entity pill default = 16 (no stray 14)', !/size:\s*o\.size \?\? 14/.test(entity));
}

/* ── A/B：真 app 行为腿 ───────────────────────────────────────────────────── */

const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AHbe0jHAAAAAElFTkSuQmCC',
  'base64',
); // 红点（v1000 表）
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
); // 蓝点（v2000 表）
const PET = {
  kind: 'pet',
  frameSize: 128,
  baseline: 112,
  cols: 4,
  rows: 2,
  actions: [
    { name: 'idle', row: 0, count: 4, frameMs: 120 },
    { name: 'busy', row: 1, count: 2, frameMs: 100 },
  ],
  stateMap: { idle: 'idle', processing: 'busy' },
};
const BOT_PATTERN = ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'];
const OPEN_CONFIG = { llm: { providers: {} }, features: { friends: true, bot: true } };
const SESSIONS = [
  {
    id: 'bot-sess-b1',
    botId: 'b1',
    name: 'Spider',
    sessionKind: 'bot',
    lastPreview: '巡检已完成，等待指令',
    lastMessageAt: 1764620000000,
    updatedAt: 1764620000000,
  },
];

function botRecord(updatedAt) {
  return {
    id: 'b1',
    name: 'Spider',
    avatarUrl: '/api/bots/b1/avatar',
    avatar: { color: '#ef4444', pattern: BOT_PATTERN },
    intro: '多节点调度与巡检助手',
    plugins: [],
    modelRef: null,
    sessionId: 'bot-sess-b1',
    createdAt: 1764610000000,
    updatedAt,
  };
}

const stubs = {
  '/api/neblink/status': { body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] } },
  '/api/conversations': { body: [] },
  '/api/friends': { body: { friends: [], incoming: [], outgoing: [] } },
  '/api/groups': { body: [] },
  '/api/groups/invites': { body: { incoming: [] } },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
  '/api/models': { body: { models: [] } },
  '/api/bots': { body: { bots: [botRecord(1000)] } },
  '/api/bots/b1': { body: { bot: { ...botRecord(1000), pet: PET } } },
  '/api/bots/b1/avatar': { raw: PNG_A, contentType: 'image/png' },
  '/api/bots/b1/pet/sheet.png': { raw: PNG_A, contentType: 'image/png' },
  '/api/bots/b1/pet/static.png': { status: 404 },
};

function petUrls(page) {
  return page.evaluate(() => {
    const readBg = (el) => {
      if (!el) return '';
      const layers = [el, ...el.querySelectorAll('.bot-avatar-pet-shadow, .bot-avatar-pet-frame')];
      for (const n of layers) {
        const m = (n.getAttribute('style') || '').match(/background-image:\s*url\("&?quot;?([^")]+)"?&?quot;\)/) || (n.getAttribute('style') || '').match(/url\(([^)]+)\)/);
        if (m) return m[1].replace(/&quot;/g, '');
      }
      const img = el.querySelector && el.querySelector('img');
      return img ? (img.getAttribute('src') || '') : '';
    };
    const row = document.querySelector('.bot-conv-row[data-session-id="bot-sess-b1"]');
    const rowAv = row ? row.querySelector('.bot-avatar-wrap') : null;
    const headerEl = document.getElementById('bot-header-avatar');
    return {
      rowFound: !!row,
      rowMarker: row ? row.dataset.__avatarConsistencyMarker || '' : null,
      rowAvatar: readBg(rowAv ? rowAv.querySelector('[data-bot-avatar-surface]') || rowAv.firstElementChild : null),
      rowSurface: rowAv && rowAv.firstElementChild ? (rowAv.firstElementChild.dataset.botAvatarSurface || '') : '',
      headerAvatar: readBg(headerEl ? headerEl.firstElementChild : null),
      headerFound: !!headerEl && headerEl.childElementCount > 0,
    };
  });
}

async function main() {
  contractAsserts();

  const loaded = loadPlaywright();
  const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
  try {
    const s = await createSession(browser, {
      width: 1440,
      height: 900,
      colorScheme: 'dark',
      apiStubs: stubs,
    });
    try {
      await s.boot({ sessionId: 'bot-sess-b1', sessions: SESSIONS, config: OPEN_CONFIG, messages: [] });
      await s.page.click('#messages-btn');
      await s.page.waitForFunction(() => !!document.querySelector('#panel-messages.active'), null, { timeout: 15000 });
      await s.page.waitForFunction(() => !!document.querySelector('.bot-conv-row[data-session-id="bot-sess-b1"]'), null, { timeout: 15000 });
      // 会话头先落定（两棵树都会换新）；行头像是否有界等待到 v=1000 本身就是判据 ——
      // 修前基线行首建于 bots 未就绪，身份标识回落在 BOT_CACHE_UPDATED 后永不重建（报障现场）。
      await s.page.waitForFunction(
        () => {
          const header = document.getElementById('bot-header-avatar');
          return !!header && header.childElementCount > 0 && /v=1000/.test(header.innerHTML);
        },
        null,
        { timeout: 15000 },
      );
      let rowUpgraded = true;
      try {
        await s.page.waitForFunction(
          () => {
            const row = document.querySelector('.bot-conv-row[data-session-id="bot-sess-b1"] .bot-avatar-wrap');
            return !!row && /v=1000/.test(row.innerHTML);
          },
          null,
          { timeout: 5000 },
        );
      } catch {
        rowUpgraded = false;
      }
      await settle(s.page, 300);

      // 行节点打标记：换版后仍在场 ⇒ 走的是就地重建，不是整行重画。
      await s.page.evaluate(() => {
        const row = document.querySelector('.bot-conv-row[data-session-id="bot-sess-b1"]');
        row.dataset.__avatarConsistencyMarker = 'phase1';
      });
      await s.page.screenshot({ path: resolve(EVIDENCE_DIR, `row-vs-header-v1000-${TREE_TAG}.png`), animations: 'disabled' });

      /* ── Bot 换形象：v1000 → v2000（真传播链驱动） ── */
      stubs['/api/bots'].body = { bots: [botRecord(2000)] };
      stubs['/api/bots/b1'].body = { bot: { ...botRecord(2000), pet: PET } };
      stubs['/api/bots/b1/pet/sheet.png'].raw = PNG_B;
      await s.page.evaluate(async () => {
        const bm = await import('/js/botMode.js');
        const data = await (await fetch('/api/bots')).json();
        bm.setCachedBots(data.bots);
      });
      await settle(s.page, 600);
      await s.page.screenshot({ path: resolve(EVIDENCE_DIR, `row-vs-header-v2000-${TREE_TAG}.png`), animations: 'disabled' });

      const after = await petUrls(s.page);
      // A0 判定放在两张阶段截图之后：对旧基线取证时先拍到「行=身份标识回落 / 头=真形象」
      // 的报障现场，再让本检查翻红（A0/A1/A2 在修前基线全红 = 报障复现）。
      ok('A0 after bots load, list row shows the bot sheet (base bug: stuck on identity-mark fallback)', rowUpgraded);
      ok('A1 row still in place (in-place update, not row rebuild)', after.rowFound && after.rowMarker === 'phase1',
        `rowFound=${after.rowFound} marker=${after.rowMarker}`);
      ok('A1 row avatar rebuilt to ?v=2000 (list no longer stale)', /v=2000/.test(after.rowAvatar),
        `rowAvatar=${after.rowAvatar}`);
      ok(`A1 row avatar surface tag kept (session-list-row)`, after.rowSurface === 'session-list-row',
        `surface=${after.rowSurface}`);
      ok('A2 header avatar follows ?v=2000 (same bot, same image)', /v=2000/.test(after.headerAvatar),
        `headerAvatar=${after.headerAvatar}`);
      const rowV = (after.rowAvatar.match(/v=(\d+)/) || [])[0];
      const headV = (after.headerAvatar.match(/v=(\d+)/) || [])[0];
      ok('A2 list row & conversation header show the SAME version', rowV === headV && rowV === 'v=2000',
        `row=${rowV} header=${headV}`);
      ok('A-case zero JS errors', s.errors.length === 0, s.errors.join('; '));

      /* ── 尺寸档面板：行内族 / 消息行槽 ── */
      const sizes = await s.page.evaluate(async () => {
        const { createBotMentionAvatarElement } = await import('/js/botComplete.js');
        const { renderBotEntityPill } = await import('/js/components/entityAvatar.js');
        const { resolveBotAvatar } = await import('/js/botAvatar.js');
        const panel = document.createElement('div');
        panel.id = 'avatar-size-panel';
        panel.style.cssText = 'position:fixed;left:16px;top:16px;z-index:99999;display:flex;gap:28px;align-items:center;padding:18px 24px;background:#0b0f14;border:1px solid #2a3441;border-radius:10px;';
        const botUpload = { id: 'b1', name: 'Spider', avatarUrl: '/api/bots/b1/avatar', updatedAt: 2000 };
        const botMark = { id: 'b9', name: 'Ghost', avatar: { color: '#22d3ee', pattern: ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'] } };
        const aImg = createBotMentionAvatarElement(botUpload); // @ 芯片角色 · 上传图腿（默认档）
        const aSvg = createBotMentionAvatarElement(botMark);   // @ 芯片角色 · 身份标识 SVG 腿（默认档）
        const pill = renderBotEntityPill({ id: 'b1', name: 'Spider' }); // 代发 footer 胶囊（默认档）
        const slot = document.createElement('span');
        slot.className = 'fm-msg-avatar'; // 消息行头像槽（真实 CSS）
        const node = resolveBotAvatar(botUpload, { mode: 'static', size: 28, surface: 'spec-msg-row' });
        slot.appendChild(node);
        panel.append(aImg, aSvg, pill, slot);
        document.body.appendChild(panel);
        const w = (el) => Math.round(el.getBoundingClientRect().width * 100) / 100;
        return {
          mentionImg: w(aImg),
          mentionSvg: w(aSvg),
          pillAv: w(pill.querySelector('.bot-identity-pill-av') || pill),
          msgSlot: w(slot),
          msgNode: w(node),
        };
      });
      await s.page.locator('#avatar-size-panel').screenshot({ path: resolve(EVIDENCE_DIR, `size-tier-panel-${TREE_TAG}.png`), animations: 'disabled' });
      ok('B1 mention avatar img leg == svg leg (same surface, same size)', sizes.mentionImg === sizes.mentionSvg,
        `img=${sizes.mentionImg} svg=${sizes.mentionSvg}`);
      ok('B2 footer pill default = 16 (inline unified tier)', sizes.pillAv === 16, `pillAv=${sizes.pillAv}`);
      ok('B1 mention inline tier = 16', sizes.mentionImg === 16, `img=${sizes.mentionImg}`);
      ok('B3 message-row slot = 28 (--bot-avatar-msg) and node matches', sizes.msgSlot === 28 && sizes.msgNode === 28,
        `slot=${sizes.msgSlot} node=${sizes.msgNode}`);
    } finally {
      await s.close();
    }
  } finally {
    await browser.close();
  }

  console.log(`bot-avatar-consistency: ${checks} PASS, ${failures.length} FAIL`);
  if (failures.length) {
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(`bot-avatar-consistency: FAIL (${e && e.message ? e.message : e})`);
  process.exit(1);
});
