#!/usr/bin/env node
// pet-avatar-h1-shadow.spec.mjs — 宠物头像 H1「落地柔影」样式回归闸（#5465）。
//
// 作者 2026-12-19 12:00 选定 H1（无边框 + 落地柔影突出 3D 感），落地口径：
//   · 三处同步：消息列表 Bot 行宠物头像、对话窗头/顶栏宠物位 #bot-header-avatar、
//     Bot 资料卡头部头像环（.bot-profile-avatar-ring--pet）；
//   · 无边框：宿主与宠物盒透明底 / 圆角 0 / 无可见边界（border 0、box-shadow none）；
//   · 宠物 translateY(-1.5px) scale(1.02)，44px 行高内不溢出、不压名字/预览；
//   · 两层主题 drop-shadow（接触影 + 柔影）+ 宿主 ::after 椭柔影，深浅两套令牌；
//   · 普通头像 / 无宠物 Bot / Lean 行一律不变（圆框原样），不留两套宠物样式并存。
//
// 判据（真 Chromium + 真前端模块，/api/bots 打桩；零端口、零生产数据）：
//   桌面 1440×900 与手机 390×844 × 深/浅两主题，逐项读 computed style：
//   H1 顶栏宠物位：宿主无边框、宠物 H1 transform/filter、::after 柔影、整帧映射；
//   H2 资料卡头部（有宠物 Bot）：环带 --pet 标记、img 无边框 + H1 transform/filter、
//      环 ::after 柔影、inline 圆角/cover 已清；
//   H3 消息列表：宠物行同 H1 无边框 + 整齐几何（落在行内、不压名字）；
//   H4 负控：Lean 行 / Lean 资料卡保持原圆框（border 1px、radius 50%、无柔影伪元素）；
//   H5 深浅令牌：H1 filter 字面命中对应主题的 contact/soft 令牌。
//
// Run: node tests/pet-avatar-h1-shadow.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const isCI = () => Boolean(process.env.CI || process.env.GITLAB_CI || process.env.GITHUB_ACTIONS);
const skip = (msg) => {
  if (isCI()) { console.error(`pet-avatar-h1-shadow: FAIL (CI): ${msg}`); process.exit(1); }
  console.error(`pet-avatar-h1-shadow: SKIP: ${msg} (exit 2 = environment, not red)`);
  process.exit(2);
};

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AHbe0jHAAAAAElFTkSuQmCC',
  'base64'
);
const AVATAR_URL = `data:image/png;base64,${PNG.toString('base64')}`;

/** 合法宠物声明（8×9 整帧映射，过 normalizePet 且能解析 idle）。 */
const PET = {
  kind: 'pet',
  frameSize: 128,
  baseline: 124,
  cols: 8,
  rows: 9,
  actions: [
    { name: 'idle', row: 0, count: 8, frameMs: 320 },
    { name: 'processing', row: 2, count: 8, frameMs: 120 },
  ],
  stateMap: { idle: 'idle', processing: 'processing' },
};

const BOT_PET = {
  id: 'bot-pet',
  name: 'Auto',
  intro: '宠物形象 Bot',
  sessionId: 'bot-sess-bot-pet',
  avatarUrl: AVATAR_URL,
  updatedAt: 1000,
  pet: PET,
  isDefault: false,
  projectIds: [],
  plugins: [],
  createdAt: 900,
  sortOrder: 0,
};
const BOT_LEAN = {
  id: 'bot-lean',
  name: 'Lean',
  intro: '普通头像对照 Bot',
  sessionId: 'bot-sess-bot-lean',
  avatarUrl: AVATAR_URL,
  updatedAt: 1000,
  isDefault: false,
  projectIds: [],
  plugins: [],
  createdAt: 900,
  sortOrder: 1,
};

const SESSIONS = [
  { id: 'main-1', name: 'Nebula', agentName: 'Nebula' },
  { id: 'bot-sess-bot-pet', name: 'Auto', sessionKind: 'bot', lastPreview: '宠物形象在线', lastMessageAt: 1766000000000, updatedAt: 1000 },
  { id: 'bot-sess-bot-lean', name: 'Lean', sessionKind: 'bot', lastPreview: '普通头像对照', lastMessageAt: 1765999000000, updatedAt: 1000 },
];

const OPEN_CONFIG = { llm: { providers: {} }, features: { friends: true, bot: true } };

const API_STUBS = {
  '/api/neblink/status': {
    body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] },
  },
  '/api/friends': { body: { friends: [], incoming: [], outgoing: [] } },
  '/api/groups': { body: [] },
  '/api/groups/invites': { body: { incoming: [] } },
  '/api/conversations': { body: [] },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
  '/api/models': { body: { models: [] } },
  '/api/bots': { body: { bots: [BOT_PET, BOT_LEAN] } },
  '/api/bots/bot-pet/pet/sheet.png': { raw: PNG, contentType: 'image/png' },
  '/api/bots/bot-pet/profile': { body: { ok: true, bot: BOT_PET, soul: '' } },
  '/api/bots/bot-pet': { body: { ok: true, bot: BOT_PET } },
  '/api/bots/bot-lean/profile': { body: { ok: true, bot: BOT_LEAN, soul: '' } },
  '/api/bots/bot-lean': { body: { ok: true, bot: BOT_LEAN } },
};

const TOKENS = {
  dark: { contact: 'rgba(0, 0, 0, 0.96)', soft: 'rgba(0, 0, 0, 0.66)' },
  light: { contact: 'rgba(34, 50, 86, 0.46)', soft: 'rgba(52, 70, 110, 0.24)' },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
const failures = [];
function ok(name, cond, detail = '') {
  checks += 1;
  if (!cond) {
    failures.push(`${name}${detail ? ' :: ' + detail : ''}`);
    console.error(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
  } else {
    console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
  }
}

const H1_TRANSFORM = 'matrix(1.02, 0, 0, 1.02, 0, -1.5)';

function expectedFilter(theme) {
  const t = TOKENS[theme];
  return `drop-shadow(${t.contact} 0px 1px 0.6px) drop-shadow(${t.soft} 0px 2.2px 1.8px)`;
}

function checkPetLook(prefix, cs, theme, { overflow = true } = {}) {
  ok(`${prefix}: 无边框（radius 0 / 透明底）`,
    cs.borderRadius === '0px' && cs.backgroundColor === 'rgba(0, 0, 0, 0)',
    JSON.stringify({ radius: cs.borderRadius, bg: cs.backgroundColor }));
  if (overflow) ok(`${prefix}: overflow visible（影可外溢）`, cs.overflow === 'visible', cs.overflow);
  ok(`${prefix}: H1 轻浮起 transform (1.02 / -1.5px)`,
    cs.transform === H1_TRANSFORM, cs.transform);
  ok(`${prefix}: H1 两层主题 drop-shadow（${theme}）`,
    cs.filter === expectedFilter(theme), cs.filter);
}

function checkAfter(prefix, after) {
  ok(`${prefix}: ::after 脚下椭圆柔影在场`,
    after.content && after.content !== 'none'
      && /radial-gradient/.test(after.backgroundImage || '')
      && /blur\(1px\)/.test(after.filter || ''),
    JSON.stringify({ content: after.content, bg: after.backgroundImage, filter: after.filter }));
}

async function probeHeader(page) {
  return page.evaluate(() => {
    const head = document.querySelector('#bot-header-avatar');
    const pet = head && head.querySelector('.bot-avatar-pet');
    if (!head || !pet) return null;
    const pick = (s, props) => Object.fromEntries(props.map((p) => [p, s[p]]));
    const after = getComputedStyle(head, '::after');
    const hr = head.getBoundingClientRect();
    const pr = pet.getBoundingClientRect();
    return {
      headCS: pick(getComputedStyle(head), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'overflow']),
      petCS: pick(getComputedStyle(pet), ['width', 'height', 'borderRadius', 'backgroundColor', 'overflow', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'transform', 'filter']),
      after: pick(after, ['content', 'backgroundImage', 'filter', 'zIndex']),
      rects: { head: { x: hr.x, y: hr.y, w: hr.width, h: hr.height }, pet: { x: pr.x, y: pr.y, w: pr.width, h: pr.height } },
    };
  });
}

async function probeProfile(page) {
  return page.evaluate(() => {
    const ring = document.querySelector('.bot-profile-avatar-ring');
    if (!ring) return null;
    const img = ring.querySelector('img');
    const pick = (s, props) => Object.fromEntries(props.map((p) => [p, s[p]]));
    const after = getComputedStyle(ring, '::after');
    return {
      marked: ring.classList.contains('bot-profile-avatar-ring--pet'),
      name: document.querySelector('.bot-profile-hero-name')?.textContent?.trim() || null,
      ringCS: pick(getComputedStyle(ring), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'overflow']),
      imgCS: img ? pick(getComputedStyle(img), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'objectFit', 'transform', 'filter']) : null,
      imgInline: img ? { borderRadius: img.style.borderRadius, objectFit: img.style.objectFit } : null,
      after: pick(after, ['content', 'backgroundImage', 'filter', 'zIndex']),
    };
  });
}

async function probeRow(page, sid) {
  return page.evaluate((sid) => {
    const row = document.querySelector(`#fm-conversations .bot-conv-row[data-session-id="${sid}"]`);
    if (!row) return null;
    const wrap = row.querySelector('.bot-avatar-wrap');
    if (!wrap) return null;
    const pet = wrap.querySelector('.bot-avatar-pet');
    const img = wrap.querySelector('img');
    const name = row.querySelector('.bot-conv-name');
    const pick = (s, props) => Object.fromEntries(props.map((p) => [p, s[p]]));
    const after = getComputedStyle(wrap, '::after');
    const rr = row.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const pr = pet ? pet.getBoundingClientRect() : null;
    const nr = name ? name.getBoundingClientRect() : null;
    return {
      hasPet: !!pet,
      wrapCS: pick(getComputedStyle(wrap), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'overflow']),
      petCS: pet ? pick(getComputedStyle(pet), ['width', 'height', 'borderRadius', 'backgroundColor', 'overflow', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'transform', 'filter']) : null,
      imgCS: img ? pick(getComputedStyle(img), ['borderRadius', 'borderTopWidth']) : null,
      after: pick(after, ['content', 'backgroundImage', 'filter']),
      rects: {
        row: { x: rr.x, y: rr.y, w: rr.width, h: rr.height },
        wrap: { x: wr.x, y: wr.y, w: wr.width, h: wr.height },
        pet: pr ? { x: pr.x, y: pr.y, w: pr.width, h: pr.height } : null,
        name: nr ? { x: nr.x, y: nr.y, w: nr.width, h: nr.height } : null,
      },
    };
  }, sid);
}

async function closeProfile(page, mobile) {
  const sel = mobile ? '.mobile-subpage .mobile-back-btn, .mobile-subpage .g2-fab' : '.bot-profile-modal-close';
  await page.evaluate((s) => {
    const btn = document.querySelector(s);
    if (btn) btn.click();
  }, sel);
  await page.waitForFunction(() => !document.querySelector('.bot-profile-avatar-ring, .bot-profile-modal, .mobile-subpage[data-subpage="bot-profile"]'), null, { timeout: 5000 }).catch(() => {});
  await sleep(120);
}

/** 打开消息列表（手机走 navController，桌面点 #messages-btn）。 */
async function openMessages(page, mobile) {
  if (mobile) {
    await page.evaluate(async () => (await import('/js/mobile/navController.js')).navigateTo('messages'));
  } else {
    await page.click('#messages-btn').catch(() => {});
    await page.waitForFunction(() => !!document.querySelector('#panel-messages.active'), null, { timeout: 10000 }).catch(() => {});
  }
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll('#fm-conversations .bot-conv-row');
    return [...rows].some((r) => r.dataset.sessionId === 'bot-sess-bot-pet')
      && [...rows].some((r) => r.dataset.sessionId === 'bot-sess-bot-lean');
  }, null, { timeout: 15000 });
  await settle(page, 250);
}

async function runCase(browser, { label, width, height, theme, mobile }) {
  const s = await createSession(browser, {
    width, height, deviceScaleFactor: 1, colorScheme: theme, locale: 'zh-CN', apiStubs: API_STUBS,
  });
  try {
    // 冷启动顺序对齐真机：Bot 快照先到位，再投递会话帧（列表行与顶栏才按 botMatch 渲染宠物/头像）。
    await s.boot({ sessionId: 'main-1', sessions: [], config: OPEN_CONFIG, messages: [] });
    await s.page.evaluate(async () => {
      const m = await import('/js/botMode.js');
      await m.ensureBotsLoaded();
    });
    await s.frame({ type: 'sessionList', sessionId: 'main-1', activeId: 'bot-sess-bot-pet', folders: [], sessions: SESSIONS });
    await s.page.evaluate((th) => {
      document.documentElement.setAttribute('data-theme', th);
      try { localStorage.setItem('theme', th); } catch {}
    }, theme);
    await settle(s.page, 250);

    // ── H1 顶栏 / 对话窗头宠物位 #bot-header-avatar ────────────────────────
    const headOk = await s.page.waitForFunction(() => {
      const head = document.getElementById('bot-header-avatar');
      const pet = head && head.querySelector('.bot-avatar-pet');
      return !!(pet && pet.getBoundingClientRect().width > 0);
    }, null, { timeout: 12000 }).then(() => true).catch(() => false);
    ok(`${label}: 顶栏宠物位挂上 .bot-avatar-pet`, headOk);
    if (headOk) {
      const hp = await probeHeader(s.page);
      ok(`${label}: 顶栏宿主无边框（border 0 / radius 0 / 透明底 / box-shadow none）`,
        hp.headCS.borderTopWidth === '0px' && hp.headCS.borderRadius === '0px'
          && hp.headCS.backgroundColor === 'rgba(0, 0, 0, 0)' && hp.headCS.boxShadow === 'none'
          && hp.headCS.overflow === 'visible',
        JSON.stringify(hp.headCS));
      checkPetLook(`${label}: 顶栏宠物`, hp.petCS, theme);
      checkAfter(`${label}: 顶栏`, hp.after);
      const hw = parseFloat(hp.petCS.width);
      const hh = parseFloat(hp.petCS.height);
      ok(`${label}: 顶栏精灵整帧映射 8×9（不写死裁切）`,
        hp.petCS.backgroundImage.includes('/api/bots/bot-pet/pet/sheet.png?v=1000')
          && hp.petCS.backgroundSize === `${hw * 8}px ${hh * 9}px`,
        `bg=${hp.petCS.backgroundImage} size=${hp.petCS.backgroundSize} pet=${hp.petCS.width}×${hp.petCS.height}`);

      // ── H2 资料卡头部（有宠物 Bot）：点顶栏头像打开 ─────────────────────
      await s.page.evaluate(() => document.getElementById('bot-header-avatar')?.click());
      const petRingOk = await s.page.waitForFunction(() => {
        const ring = document.querySelector('.bot-profile-avatar-ring--pet');
        return !!(ring && ring.querySelector('img'));
      }, null, { timeout: 10000 }).then(() => true).catch(() => false);
      ok(`${label}: 宠物 Bot 资料卡头部环带 --pet 标记`, petRingOk);
      if (petRingOk) {
        const pp = await probeProfile(s.page);
        ok(`${label}: 资料卡环无边框（透明底 / radius 0 / overflow visible）`,
          pp.ringCS.borderTopWidth === '0px' && pp.ringCS.borderRadius === '0px'
            && pp.ringCS.backgroundColor === 'rgba(0, 0, 0, 0)' && pp.ringCS.overflow === 'visible',
          JSON.stringify(pp.ringCS));
        ok(`${label}: 资料卡头像图无边框 + contain`,
          pp.imgCS.borderTopWidth === '0px' && pp.imgCS.borderRadius === '0px'
            && pp.imgCS.backgroundColor === 'rgba(0, 0, 0, 0)' && pp.imgCS.boxShadow === 'none'
            && pp.imgCS.objectFit === 'contain',
          JSON.stringify(pp.imgCS));
        ok(`${label}: 资料卡头像图 inline 圆角/cover 已清（不留两套并存）`,
          pp.imgInline.borderRadius === '0px' && pp.imgInline.objectFit === 'contain',
          JSON.stringify(pp.imgInline));
        checkPetLook(`${label}: 资料卡头像图`, pp.imgCS, theme, { overflow: false });
        checkAfter(`${label}: 资料卡`, pp.after);
      }
      await closeProfile(s.page, mobile);

      // ── H3 消息列表宠物行 ─────────────────────────────────────────────
      await openMessages(s.page, mobile);
      const petRow = await probeRow(s.page, 'bot-sess-bot-pet');
      ok(`${label}: 消息列表宠物行有 .bot-avatar-pet`, !!(petRow && petRow.hasPet));
      if (petRow && petRow.hasPet) {
        ok(`${label}: 列表宿主无边框（border 0 / radius 0 / 透明底 / overflow visible）`,
          petRow.wrapCS.borderTopWidth === '0px' && petRow.wrapCS.borderRadius === '0px'
            && petRow.wrapCS.backgroundColor === 'rgba(0, 0, 0, 0)' && petRow.wrapCS.overflow === 'visible',
          JSON.stringify(petRow.wrapCS));
        checkPetLook(`${label}: 列表宠物`, petRow.petCS, theme);
        checkAfter(`${label}: 列表`, petRow.after);
        const pw = parseFloat(petRow.petCS.width);
        const ph = parseFloat(petRow.petCS.height);
        ok(`${label}: 列表精灵整帧映射 8×9`,
          petRow.petCS.backgroundImage.includes('/api/bots/bot-pet/pet/sheet.png?v=1000')
            && petRow.petCS.backgroundSize === `${pw * 8}px ${ph * 9}px`,
          `bg=${petRow.petCS.backgroundImage} size=${petRow.petCS.backgroundSize}`);
        // 几何：44px 行内不溢出、不压名字（transform 后可视盒）
        const { row, pet, name } = petRow.rects;
        if (mobile) ok(`${label}: 列表行高 44px 未变`, Math.round(row.h) === 44, `rowH=${row.h}`);
        // translateY(-1.5px) 是 H1 的「轻浮起」：可视盒顶允许上浮 ≤1.5px（行高外仅亚像素），
        // 底部必须仍在行内（像素级相邻行取证见 impl-h1 对比图与 diff 自检）。
        ok(`${label}: 宠物可视盒不越出行底、上浮不超过 1.5px`,
          pet.y >= row.y - 1.6 && pet.y + pet.h <= row.y + row.h + 0.01,
          JSON.stringify({ rowY: row.y, rowB: row.y + row.h, petY: pet.y, petB: pet.y + pet.h }));
        ok(`${label}: 宠物不压名称/时间（横向分离）`,
          pet.x + pet.w <= name.x + 0.01,
          JSON.stringify({ petR: pet.x + pet.w, nameL: name.x }));
      }

      // ── H4 负控：Lean 行保持原圆框 ─────────────────────────────────────
      const leanRow = await probeRow(s.page, 'bot-sess-bot-lean');
      ok(`${label}: Lean 行无宠物节点（回落普通头像）`, !!(leanRow && !leanRow.hasPet && leanRow.imgCS));
      if (leanRow && !leanRow.hasPet) {
        ok(`${label}: Lean 行宿主保持圆框（border 1px / radius 50%）`,
          leanRow.wrapCS.borderTopWidth === '1px' && leanRow.wrapCS.borderRadius === '50%'
            && leanRow.wrapCS.backgroundColor !== 'rgba(0, 0, 0, 0)',
          JSON.stringify(leanRow.wrapCS));
        ok(`${label}: Lean 行头像图保持圆角 50%`,
          leanRow.imgCS.borderRadius === '50%', JSON.stringify(leanRow.imgCS));
        ok(`${label}: Lean 行无 H1 柔影伪元素`,
          !leanRow.after.content || leanRow.after.content === 'none',
          JSON.stringify(leanRow.after));
      }

      // ── H4 负控：Lean 资料卡保持原圆框、无 --pet 标记 ───────────────────
      await s.page.locator('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-lean"] .bot-avatar-wrap').click();
      const leanRingOk = await s.page.waitForFunction(() => {
        const ring = document.querySelector('.bot-profile-avatar-ring');
        return !!(ring && ring.querySelector('img'));
      }, null, { timeout: 10000 }).then(() => true).catch(() => false);
      ok(`${label}: Lean 资料卡头像环出现`, leanRingOk);
      if (leanRingOk) {
        await sleep(250); // 等 fetchBotPet(null) 落定：不得加 --pet
        const lp = await probeProfile(s.page);
        ok(`${label}: Lean 资料卡环不带 --pet 标记`, lp && lp.marked === false, JSON.stringify(lp && { marked: lp.marked, name: lp.name }));
        ok(`${label}: Lean 资料卡头像图保持圆框（border 1px / radius 50% / cover）`,
          lp.imgCS.borderTopWidth === '1px' && lp.imgCS.borderRadius === '50%' && lp.imgCS.objectFit === 'cover',
          JSON.stringify(lp.imgCS));
        ok(`${label}: Lean 资料卡无 H1 柔影伪元素`,
          !lp.after.content || lp.after.content === 'none', JSON.stringify(lp.after));
      }
      await closeProfile(s.page, mobile);
    }

    ok(`${label}: 零页面 JS 异常`, s.errors.length === 0, s.errors.join(' ; '));
  } finally {
    await s.close();
  }
}

let mod;
try { ({ mod } = loadPlaywright()); } catch (e) { skip(String(e.message).split('\n')[0]); }
let browser;
try { ({ browser } = await launchBrowser(mod)); } catch (e) { skip(String(e.message).split('\n')[0]); }

try {
  await runCase(browser, { label: 'desktop-1440-dark', width: 1440, height: 900, theme: 'dark', mobile: false });
  await runCase(browser, { label: 'desktop-1440-light', width: 1440, height: 900, theme: 'light', mobile: false });
  await runCase(browser, { label: 'mobile-390-dark', width: 390, height: 844, theme: 'dark', mobile: true });
  await runCase(browser, { label: 'mobile-390-light', width: 390, height: 844, theme: 'light', mobile: true });
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\npet-avatar-h1-shadow: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\npet-avatar-h1-shadow: ${checks} PASS`);