#!/usr/bin/env node
// pet-avatar-h1-shadow.spec.mjs — 宠物头像 H1「落地柔影」样式回归闸（#5465）+
// 尺寸分档柔影与影恒定（#5512，作者 2026-12-20 11:12 裁定）。
//
// 作者 2026-12-19 12:00 选定 H1（无边框 + 落地柔影突出 3D 感），落地口径：
//   · 三处同步：消息列表 Bot 行宠物头像、对话窗头/顶栏宠物位 #bot-header-avatar、
//     Bot 资料卡头部头像环（.bot-profile-avatar-ring--pet）；
//   · 无边框：宿主与宠物盒透明底 / 圆角 0 / 无可见边界（border 0、box-shadow none）；
//   · 宠物 translateY(-1.5px) scale(1.02)，44px 行高内不溢出、不压名字/预览；
//   · 两层主题 drop-shadow（接触影 + 柔影）+ 宿主 ::after 椭柔影，深浅两套令牌；
//   · 普通头像 / 无宠物 Bot / Lean 行一律不变（圆框原样），不留两套宠物样式并存。
//
// #5512 增量口径：
//   · 影恒定：贴身影画在剪影层（.bot-avatar-pet-shadow = 静态 idle 首帧 +
//     brightness(0) + drop-shadow），动画帧层 .bot-avatar-pet-frame 零 filter；
//     播放中剪影层逐像素恒定（两时刻截图相等）而动画帧确实在动（对照差分）；
//   · 尺寸分档：≥40 full（=H1 同参）/ 28–39 single 单层 / 24–27 faint 极淡单层 /
//     ≤23 none 不画影；档位 = petShadowTier（唯一边界落点）写 data-pet-shadow，
//     botMode.css 唯一分档规则落点；低档不浮起、宿主椭圆关停；
//   · 令牌：--pet-avatar-contact-1 / --pet-avatar-soft-24 亮暗各两套；
//   · 剂量（作者 2026-12-23 10:53 报障「阴影有点太重了」裁定）：剪影层整层
//     opacity 0.5——idle 首帧剪影与工作态姿势差区域不再以不透明纯黑露出；暗档
//     令牌同步减半（0.96/0.66/0.8/0.5 → 0.5/0.28/0.42/0.24，与亮档同尺度）。
//   · 宿主补面：气泡旁 .fm-msg-avatar / .fm-avatar 系宿主 :has(> .bot-avatar-pet)
//     去框规则就位（宠物今日不挂这些面，unify 后命中——用合成 DOM 断言）。
//
// 判据（真 Chromium + 真前端模块，/api/bots 打桩；零端口、零生产数据）：
//   桌面 1440×900 与手机 390×844 × 深/浅两主题，逐项读 computed style：
//   H1 顶栏宠物位：宿主无边框、宠物 H1 transform、剪影层 H1 filter、::after 柔影、
//      整帧映射（帧层）；
//   H2 资料卡头部（有宠物 Bot）：环带 --pet 标记、img 无边框 + H1 transform/filter、
//      环 ::after 柔影、inline 圆角/cover 已清；
//   H3 消息列表：宠物行同 H1 无边框 + 整齐几何（落在行内、不压名字）；
//   H4 负控：Lean 行 / Lean 资料卡保持原圆框（border 1px、radius 50%、无柔影伪元素）；
//   H5 深浅令牌：剪影层 filter 字面命中对应主题的 contact/soft 令牌；
//   T1 分档令牌与档位判定：root 令牌读数 × petShadowTier 全边界 × 合成 DOM 四档
//      computed style（含 24 极淡可见、16 none 无影）；
//   T2 影恒定：帧隐藏剪影层两时刻截图逐像素相等 + 帧可见时两时刻截图不同；
//   T3 reduced-motion：reduce 下挂载即 idle 首帧、剪影层在场、位置恒定。
//
// Run: node tests/pet-avatar-h1-shadow.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import zlib from 'node:zlib';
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

/** 8×1 真彩精灵表（8 列各自纯色）：T2 像素级对照组需要「帧与帧可见不同」——
 *  1×1 打桩表会把 8 帧渲染成同一色块，动画像素对照会空转。仅 T2 用例依赖帧差异。 */
function makeSheetPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8bit RGB
  const colors = [[178, 64, 64], [64, 178, 64], [64, 64, 178], [178, 178, 64], [64, 178, 178], [178, 64, 178], [130, 130, 130], [238, 238, 238]];
  const raw = Buffer.concat([Buffer.from([0]), ...colors.map((c) => Buffer.from(c))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const SHEET_PNG = makeSheetPng();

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
  '/api/bots/bot-pet/pet/sheet.png': { raw: SHEET_PNG, contentType: 'image/png' },
  '/api/bots/bot-pet/profile': { body: { ok: true, bot: BOT_PET, soul: '' } },
  '/api/bots/bot-pet': { body: { ok: true, bot: BOT_PET } },
  '/api/bots/bot-lean/profile': { body: { ok: true, bot: BOT_LEAN, soul: '' } },
  '/api/bots/bot-lean': { body: { ok: true, bot: BOT_LEAN } },
};

const TOKENS = {
  dark: { contact: 'rgba(0, 0, 0, 0.5)', soft: 'rgba(0, 0, 0, 0.28)' },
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

/** #5512：剪影层 filter（brightness(0) 起手 + H1 双层 drop-shadow，full 档默认）。 */
function expectedShadowFilter(theme) {
  return `brightness(0) ${expectedFilter(theme)}`;
}

/** #5512 分档令牌（base.css 四档位块；键序与 computed 读数无关，只比对值）。 */
const TIER_TOKENS = {
  dark: { 'contact-1': 'rgba(0, 0, 0, 0.42)', 'soft-24': 'rgba(0, 0, 0, 0.24)' },
  light: { 'contact-1': 'rgba(34, 50, 86, 0.4)', 'soft-24': 'rgba(52, 70, 110, 0.2)' },
};

/** #5512 分档：剪影层各档 filter。 */
function expectedTierShadowFilter(tier, theme) {
  if (tier === 'single') return `brightness(0) drop-shadow(${TIER_TOKENS[theme]['contact-1']} 0px 1px 1px)`;
  if (tier === 'faint') return `brightness(0) drop-shadow(${TIER_TOKENS[theme]['soft-24']} 0px 1px 0.8px)`;
  return null; // none 档整层 display:none，不读 filter
}

/** 静态形态（资料卡头像图）：H1 transform/filter 仍画在元素自身（无动画，无剪影层）。 */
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

/** 动态形态（#5512 三件套）：容器管 transform（full 档），剪影层管 filter，帧层零 filter。 */
function checkPetNodeLook(prefix, petCS, shadowCS, theme, { overflow = true } = {}) {
  ok(`${prefix}: 无边框（radius 0 / 透明底）`,
    petCS.borderRadius === '0px' && petCS.backgroundColor === 'rgba(0, 0, 0, 0)',
    JSON.stringify({ radius: petCS.borderRadius, bg: petCS.backgroundColor }));
  if (overflow) ok(`${prefix}: overflow visible（影可外溢）`, petCS.overflow === 'visible', petCS.overflow);
  ok(`${prefix}: H1 轻浮起 transform 在容器 (1.02 / -1.5px)`,
    petCS.transform === H1_TRANSFORM, petCS.transform);
  ok(`${prefix}: 容器零 filter（影已移到剪影层）`, petCS.filter === 'none', petCS.filter);
  ok(`${prefix}: 剪影层 brightness(0)+H1 两层主题 drop-shadow（${theme}）`,
    shadowCS.filter === expectedShadowFilter(theme), shadowCS.filter);
  ok(`${prefix}: 剪影层剂量 opacity 0.5（2026-12-23 阴影减重裁定）`,
    shadowCS.opacity === '0.5', shadowCS.opacity);
  ok(`${prefix}: 剪影层平滑采样（小尺寸预缩批：NN 只该用于放大，缩小恒糊）`,
    shadowCS.imageRendering === 'auto', shadowCS.imageRendering);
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
    const shadow = pet.querySelector('.bot-avatar-pet-shadow');
    const frame = pet.querySelector('.bot-avatar-pet-frame');
    const hr = head.getBoundingClientRect();
    const pr = pet.getBoundingClientRect();
    return {
      headCS: pick(getComputedStyle(head), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'overflow']),
      petCS: pick(getComputedStyle(pet), ['width', 'height', 'borderRadius', 'backgroundColor', 'overflow', 'transform', 'filter']),
      tier: pet.getAttribute('data-pet-shadow') || null,
      petSheet: pet.getAttribute('data-pet-sheet') || null,
      shadowCS: shadow ? pick(getComputedStyle(shadow), ['filter', 'opacity', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'imageRendering']) : null,
      frameCS: frame ? pick(getComputedStyle(frame), ['filter', 'backgroundImage', 'backgroundSize', 'backgroundPosition']) : null,
      after: pick(after, ['content', 'backgroundImage', 'filter', 'zIndex']),
      rects: { head: { x: hr.x, y: hr.y, w: hr.width, h: hr.height }, pet: { x: pr.x, y: pr.y, w: pr.width, h: pr.height } },
    };
  });
}

/** 资料卡探针（有界等 pet 落定）：环会因数据刷新重渲，重渲瞬间是首帧 img——探针若
 *  恰好踩进该窗口会采到 img 形态（nodeKind='img'，资料卡组断言随机红；base 上就有的
 *  竞态，负载下放大）。这里轮询到 nodeKind==='pet'（或超时返回最后一采）再判。 */
async function probeProfileSettled(page, timeoutMs = 8000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await probeProfile(page);
    if (last && last.nodeKind === 'pet') return last;
    await sleep(100);
  }
  return last;
}

async function probeProfile(page) {
  return page.evaluate(() => {
    const ring = document.querySelector('.bot-profile-avatar-ring');
    if (!ring) return null;
    const img = ring.querySelector('img');
    const pet = ring.querySelector('.bot-avatar-pet');
    const node = pet || img;
    const pick = (s, props) => Object.fromEntries(props.map((p) => [p, s[p]]));
    const after = getComputedStyle(ring, '::after');
    return {
      marked: ring.classList.contains('bot-profile-avatar-ring--pet'),
      name: document.querySelector('.bot-profile-hero-name')?.textContent?.trim() || null,
      // 2026-12-21 统一口径：环内最终节点 = 静态形象 img（static.png 可取）或旧 Bot
      // 的精灵表 idle 首帧 span；上传图 img 不得在场。
      nodeKind: pet ? 'pet' : (img ? 'img' : null),
      imgSrc: img ? (img.getAttribute('src') || '') : null,
      petSheet: pet ? (pet.getAttribute('data-pet-sheet') || null) : null,
      petBg: pet
        ? [pet.getAttribute('style') || '',
          ...[...pet.querySelectorAll('.bot-avatar-pet-shadow, .bot-avatar-pet-frame')].map((n) => n.getAttribute('style') || '')].join('|')
        : null,
      ringCS: pick(getComputedStyle(ring), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'overflow']),
      nodeCS: node ? pick(getComputedStyle(node), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'objectFit', 'transform', 'filter']) : null,
      nodeInline: node ? { borderRadius: node.style.borderRadius, objectFit: node.style.objectFit } : null,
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
    const shadow = pet && pet.querySelector('.bot-avatar-pet-shadow');
    const frame = pet && pet.querySelector('.bot-avatar-pet-frame');
    const rr = row.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const pr = pet ? pet.getBoundingClientRect() : null;
    const nr = name ? name.getBoundingClientRect() : null;
    return {
      hasPet: !!pet,
      tier: pet ? (pet.getAttribute('data-pet-shadow') || null) : null,
      petSheet: pet ? (pet.getAttribute('data-pet-sheet') || null) : null,
      wrapCS: pick(getComputedStyle(wrap), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'boxShadow', 'overflow']),
      petCS: pet ? pick(getComputedStyle(pet), ['width', 'height', 'borderRadius', 'backgroundColor', 'overflow', 'transform', 'filter']) : null,
      shadowCS: shadow ? pick(getComputedStyle(shadow), ['filter', 'opacity', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'imageRendering']) : null,
      frameCS: frame ? pick(getComputedStyle(frame), ['filter', 'backgroundImage', 'backgroundSize', 'backgroundPosition']) : null,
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

async function runCase(browser, { label, width, height, theme, mobile, animated = false }) {
  const s = await createSession(browser, {
    width, height, deviceScaleFactor: 1, colorScheme: theme, locale: 'zh-CN', apiStubs: API_STUBS,
    // harness 默认 reduce（确定性）；验「动效在跑 + 影恒定」的用例显式放开。
    ...(animated ? { reducedMotion: 'no-preference' } : {}),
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
      checkPetNodeLook(`${label}: 顶栏宠物`, hp.petCS, hp.shadowCS, theme);
      ok(`${label}: 顶栏档位 = full（槽位 40/48 ≥40，=H1 同参）`, hp.tier === 'full', hp.tier);
      checkAfter(`${label}: 顶栏`, hp.after);
      const hw = parseFloat(hp.petCS.width);
      const hh = parseFloat(hp.petCS.height);
      ok(`${label}: 顶栏精灵整帧映射 8×9（不写死裁切，帧层）`,
        hp.petSheet && hp.petSheet.includes('/api/bots/bot-pet/pet/sheet.png?v=1000')
          && hp.frameCS && hp.frameCS.backgroundImage.startsWith('url("data:image/png')
          && hp.frameCS.backgroundSize === `${hw * 8}px ${hh * 9}px`,
        `sheet=${hp.petSheet} bg=${(hp.frameCS && hp.frameCS.backgroundImage || '').slice(0, 40)} size=${hp.frameCS && hp.frameCS.backgroundSize} pet=${hp.petCS.width}×${hp.petCS.height}`);
      ok(`${label}: 帧层零 filter（影不随帧抖的前提）`,
        hp.frameCS && hp.frameCS.filter === 'none', hp.frameCS && hp.frameCS.filter);
      ok(`${label}: 剪影层停 idle 首帧（恒定影子源）`,
        hp.shadowCS && hp.shadowCS.backgroundPosition === '0px 0px', hp.shadowCS && hp.shadowCS.backgroundPosition);

      // ── H2 资料卡头部（有宠物 Bot）：点顶栏头像打开 ─────────────────────
      // 2026-12-21 统一口径修复（作者报障「资料页显示上传图、列表/群聊显示动态头像」）：
      // 资料卡与全站同源同图——有形象 ⇒ 形象赢（本夹具无 static.png ⇒ 精灵表 idle
      // 首帧 span），绝不再「保 <img> 契约」回落上传图（keepImgFallback 已删）。
      await s.page.evaluate(() => document.getElementById('bot-header-avatar')?.click());
      const petRingOk = await s.page.waitForFunction(() => {
        const ring = document.querySelector('.bot-profile-avatar-ring--pet');
        // 🔴 等 **pet 节点本身**：同步首帧 img（上传图/身份标识）必然先在，等「img 或
        // pet」会在异步升级落地前采到 img（base 上就存在的竞态，资料卡组断言随机红）。
        return !!(ring && ring.querySelector('.bot-avatar-pet'));
      }, null, { timeout: 10000 }).then(() => true).catch(() => false);
      ok(`${label}: 宠物 Bot 资料卡头部环带 --pet 标记`, petRingOk);
      if (petRingOk) {
        const pp = await probeProfileSettled(s.page);
        ok(`${label}: 资料卡展示的是动态头像（精灵表 idle 首帧），上传图不在场（统一口径回归）`,
          pp.nodeKind === 'pet' && /sheet\.png\?v=1000/.test(pp.petSheet || ''),
          JSON.stringify({ kind: pp.nodeKind, src: pp.imgSrc, sheet: pp.petSheet, bg: (pp.petBg || '').slice(0, 160) }));
        ok(`${label}: 资料卡环无边框（透明底 / radius 0 / overflow visible）`,
          pp.ringCS.borderTopWidth === '0px' && pp.ringCS.borderRadius === '0px'
            && pp.ringCS.backgroundColor === 'rgba(0, 0, 0, 0)' && pp.ringCS.overflow === 'visible',
          JSON.stringify(pp.ringCS));
        ok(`${label}: 资料卡头像节点无边框（border 0 / radius 0 / 透明底 / 零 box-shadow）`,
          pp.nodeCS.borderTopWidth === '0px' && pp.nodeCS.borderRadius === '0px'
            && pp.nodeCS.backgroundColor === 'rgba(0, 0, 0, 0)' && pp.nodeCS.boxShadow === 'none',
          JSON.stringify(pp.nodeCS));
        checkPetLook(`${label}: 资料卡头像节点`, pp.nodeCS, theme, { overflow: false });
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
        checkPetNodeLook(`${label}: 列表宠物`, petRow.petCS, petRow.shadowCS, theme);
        ok(`${label}: 列表档位 = full（槽位 40 ≥40）`, petRow.tier === 'full', petRow.tier);
        checkAfter(`${label}: 列表`, petRow.after);
        const pw = parseFloat(petRow.petCS.width);
        const ph = parseFloat(petRow.petCS.height);
        ok(`${label}: 列表精灵整帧映射 8×9（帧层）`,
          petRow.petSheet && petRow.petSheet.includes('/api/bots/bot-pet/pet/sheet.png?v=1000')
            && petRow.frameCS && petRow.frameCS.backgroundImage.startsWith('url("data:image/png')
            && petRow.frameCS.backgroundSize === `${pw * 8}px ${ph * 9}px`,
          `sheet=${petRow.petSheet} bg=${(petRow.frameCS && petRow.frameCS.backgroundImage || '').slice(0, 40)} size=${petRow.frameCS && petRow.frameCS.backgroundSize}`);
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
        const lp = await probeProfileSettled(s.page);
        ok(`${label}: Lean 资料卡环不带 --pet 标记`, lp && lp.marked === false, JSON.stringify(lp && { marked: lp.marked, name: lp.name }));
        ok(`${label}: Lean 资料卡头像保持上传图圆框（border 1px / radius 50% / cover）`,
          lp.nodeKind === 'img' && lp.nodeCS.borderTopWidth === '1px' && lp.nodeCS.borderRadius === '50%' && lp.nodeCS.objectFit === 'cover',
          JSON.stringify(lp && { kind: lp.nodeKind, nodeCS: lp.nodeCS }));
        ok(`${label}: Lean 资料卡无 H1 柔影伪元素`,
          !lp.after.content || lp.after.content === 'none', JSON.stringify(lp.after));
      }
      await closeProfile(s.page, mobile);

      // ── T1 分档令牌与档位判定（#5512）：root 令牌 × petShadowTier 边界 × 合成 DOM 四档 ──
      const t1 = await s.page.evaluate(async (th) => {
        const cs = getComputedStyle(document.documentElement);
        const token = (n) => cs.getPropertyValue(n).trim();
        const m = await import('/js/botAvatar.js');
        const tiers = {};
        for (const px of [12, 16, 20, 23, 24, 27, 28, 32, 36, 38, 39, 40, 44, 48, 64, 72]) tiers[px] = m.petShadowTier(px);
        // 合成 DOM（真实 CSS 命中）：气泡旁宿主 28/single + 联系人行宿主 36/single
        // + 24/faint + 16/none + 40/full；读 computed 后即拆除。
        const pick = (s2, props) => Object.fromEntries(props.map((p) => [p, s2[p]]));
        const mk = (hostCls, size, tier) => {
          const host = document.createElement('span');
          host.className = hostCls;
          const pet = document.createElement('span');
          pet.className = 'bot-avatar-pet';
          pet.dataset.petShadow = tier;
          pet.style.width = `${size}px`;
          pet.style.height = `${size}px`;
          const shadow = document.createElement('i');
          shadow.className = 'bot-avatar-pet-shadow';
          const frame = document.createElement('i');
          frame.className = 'bot-avatar-pet-frame';
          pet.append(shadow, frame);
          host.appendChild(pet);
          document.body.appendChild(host);
          return {
            host: pick(getComputedStyle(host), ['borderTopWidth', 'borderRadius', 'backgroundColor', 'overflow']),
            pet: pick(getComputedStyle(pet), ['transform', 'filter']),
            shadow: pick(getComputedStyle(shadow), ['filter', 'opacity', 'display']),
            frame: pick(getComputedStyle(frame), ['filter']),
          };
        };
        const fx = {
          bubble28: mk('fm-msg-avatar', 28, 'single'),
          contact36: mk('fm-avatar fm-avatar-36', 36, 'single'),
          faint24: mk('fm-avatar fm-avatar-32', 24, 'faint'),
          none16: mk('fm-avatar fm-avatar-32', 16, 'none'),
          full40: mk('bot-avatar-wrap', 40, 'full'),
        };
        for (const el of document.querySelectorAll('body > .fm-msg-avatar, body > .fm-avatar, body > .bot-avatar-wrap')) el.remove();
        return { tokens: { c1: token('--pet-avatar-contact-1'), s24: token('--pet-avatar-soft-24') }, tiers, fx };
      }, theme);
      ok(`${label}: 分档令牌 --pet-avatar-contact-1（${theme}）`,
        t1.tokens.c1 === TIER_TOKENS[theme]['contact-1'], t1.tokens.c1);
      ok(`${label}: 分档令牌 --pet-avatar-soft-24（${theme}）`,
        t1.tokens.s24 === TIER_TOKENS[theme]['soft-24'], t1.tokens.s24);
      const tierWant = { 12: 'none', 16: 'none', 20: 'none', 23: 'none', 24: 'faint', 27: 'faint', 28: 'single', 32: 'single', 36: 'single', 38: 'single', 39: 'single', 40: 'full', 44: 'full', 48: 'full', 64: 'full', 72: 'full' };
      ok(`${label}: petShadowTier 边界全对（唯一档位边界落点）`,
        JSON.stringify(t1.tiers) === JSON.stringify(tierWant), JSON.stringify(t1.tiers));
      ok(`${label}: 气泡旁宿主 28px 去框命中（border 0 / radius 0 / 透明底 / overflow visible）`,
        t1.fx.bubble28.host.borderTopWidth === '0px' && t1.fx.bubble28.host.borderRadius === '0px'
          && t1.fx.bubble28.host.backgroundColor === 'rgba(0, 0, 0, 0)' && t1.fx.bubble28.host.overflow === 'visible',
        JSON.stringify(t1.fx.bubble28.host));
      ok(`${label}: 联系人行宿主 36px 去框命中`,
        t1.fx.contact36.host.borderTopWidth === '0px' && t1.fx.contact36.host.borderRadius === '0px'
          && t1.fx.contact36.host.backgroundColor === 'rgba(0, 0, 0, 0)' && t1.fx.contact36.host.overflow === 'visible',
        JSON.stringify(t1.fx.contact36.host));
      ok(`${label}: 28px single 档 = 单层贴身影 + 不浮起`,
        t1.fx.bubble28.pet.transform === 'none'
          && t1.fx.bubble28.shadow.filter === expectedTierShadowFilter('single', theme),
        JSON.stringify({ tr: t1.fx.bubble28.pet.transform, fl: t1.fx.bubble28.shadow.filter }));
      ok(`${label}: 24px faint 档 = 极淡单层（可见但极淡）+ 不浮起`,
        t1.fx.faint24.pet.transform === 'none'
          && t1.fx.faint24.shadow.filter === expectedTierShadowFilter('faint', theme),
        JSON.stringify({ tr: t1.fx.faint24.pet.transform, fl: t1.fx.faint24.shadow.filter }));
      ok(`${label}: 16px none 档 = 无影（剪影层不画）+ 不浮起`,
        t1.fx.none16.pet.transform === 'none' && t1.fx.none16.pet.filter === 'none'
          && t1.fx.none16.shadow.display === 'none',
        JSON.stringify({ tr: t1.fx.none16.pet.transform, disp: t1.fx.none16.shadow.display }));
      ok(`${label}: 40px full 档 = H1 同参（浮起 + 双层影）`,
        t1.fx.full40.pet.transform === H1_TRANSFORM
          && t1.fx.full40.shadow.filter === expectedShadowFilter(theme)
          && t1.fx.full40.shadow.opacity === '0.5'
          && t1.fx.full40.frame.filter === 'none',
        JSON.stringify({ tr: t1.fx.full40.pet.transform, fl: t1.fx.full40.shadow.filter }));

      // ── T3（减动效用例）：reduce 下帧层钉在 idle 首帧、700ms 位置恒定（无 rAF 推进）──
      if (!animated) {
        const posA = await s.page.evaluate(() => {
          const f = document.querySelector('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-pet"] .bot-avatar-pet-frame');
          return f ? f.style.backgroundPosition : null;
        });
        await sleep(700);
        const posB = await s.page.evaluate(() => {
          const f = document.querySelector('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-pet"] .bot-avatar-pet-frame');
          return f ? f.style.backgroundPosition : null;
        });
        ok(`${label}: reduce 下帧层 = idle 首帧且恒定`, posA === '0px 0px' && posB === '0px 0px',
          `A=${posA} B=${posB}`);
      }

      // ── T2 影恒定（动效用例）：帧隐藏后剪影层两时刻逐像素相等；帧可见时动画确实在动 ──
      if (animated) {
        // 面板态感知恢复（#messages-btn 是开关，盲点会把它切关）：只有「面板未激活
        // 或宠物盒不可见」时才点一次；Lean 资料卡开合后面板本就保持激活。
        const ensure = await s.page.evaluate(() => {
          const panel = document.getElementById('panel-messages');
          const pet = document.querySelector('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-pet"] .bot-avatar-pet');
          return { active: !!(panel && panel.classList.contains('active')), petW: pet ? pet.getBoundingClientRect().width : 0 };
        });
        if (!ensure.active || ensure.petW <= 0) {
          await s.page.click('#messages-btn').catch(() => {});
          await settle(s.page, 400);
        }
        await s.page.evaluate(() => {
          const row = document.querySelector('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-pet"]');
          if (row) row.scrollIntoView({ block: 'center' });
        });
        await settle(s.page, 250);
        const petBox = await s.page.evaluate(() => {
          const pet = document.querySelector('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-pet"] .bot-avatar-pet');
          if (!pet) return null;
          const r = pet.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height, vw: window.innerWidth, vh: window.innerHeight };
        });
        ok(`${label}: T2 前置：列表宠物在场且包围盒有效`,
          !!petBox && petBox.width > 0 && petBox.height > 0
          && petBox.x >= 0 && petBox.y >= 0
          && petBox.x + petBox.width <= petBox.vw && petBox.y + petBox.height <= petBox.vh,
          JSON.stringify(petBox));
        if (petBox && petBox.width > 0 && petBox.height > 0) {
          const rowSel = '#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-pet"]';
          const clip = { x: petBox.x, y: petBox.y, width: petBox.width, height: petBox.height };
          // 对照组先行：帧层 bgPos 推进（rAF 在跑）+ 三张全彩截图两两有差异（真彩
          // 8 帧表下帧与帧可见不同）⇒ clip 区域有效、动画像素确在变化。
          const posSeq = [];
          const shot = async (hideFrame) => {
            const pos = await s.page.evaluate((sel) => {
              const row = document.querySelector(sel);
              const f = row && row.querySelector('.bot-avatar-pet-frame');
              return f ? f.style.backgroundPosition : null;
            }, rowSel);
            posSeq.push(pos);
            await s.page.evaluate(({ sel, hide }) => {
              const row = document.querySelector(sel);
              const f = row && row.querySelector('.bot-avatar-pet-frame');
              const badge = row && row.querySelector('.bot-conv-status');
              if (f) f.style.visibility = hide ? 'hidden' : '';
              if (badge) badge.style.visibility = hide ? 'hidden' : '';
            }, { sel: rowSel, hide: hideFrame });
            const buf = await s.page.screenshot({ clip });
            await s.page.evaluate((sel) => {
              const row = document.querySelector(sel);
              const f = row && row.querySelector('.bot-avatar-pet-frame');
              const badge = row && row.querySelector('.bot-conv-status');
              if (f) f.style.visibility = '';
              if (badge) badge.style.visibility = '';
            }, rowSel);
            return buf;
          };
          const fu = [await shot(false), await (async () => { await sleep(400); return shot(false); })(), await (async () => { await sleep(400); return shot(false); })()];
          const posMoved = new Set(posSeq).size >= 2;
          const pixMoved = Buffer.compare(fu[0], fu[1]) !== 0 || Buffer.compare(fu[1], fu[2]) !== 0 || Buffer.compare(fu[0], fu[2]) !== 0;
          ok(`${label}: 对照组：动画帧确实在动（bgPos 推进 ${posSeq.join(' → ')}；全彩截图两两有差异）`,
            posMoved && pixMoved, `posMoved=${posMoved} pixMoved=${pixMoved}`);
          // 帧隐藏：剪影层两时刻逐像素相等 ⇒ 影恒定不随帧抖（对照组已排除空 clip 空转）。
          const sh1 = await shot(true);
          await sleep(700);
          const sh2 = await shot(true);
          ok(`${label}: 剪影层两时刻逐像素相等（影恒定不随帧抖）`,
            Buffer.compare(sh1, sh2) === 0, `bytes=${sh1.length}/${sh2.length}`);
        }
      }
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
  // 动效用例（no-preference）：影恒定 T2 的唯一落点（reduce 用例不播帧，恒定断言会空转）。
  await runCase(browser, { label: 'animated-desktop-1440-dark', width: 1440, height: 900, theme: 'dark', mobile: false, animated: true });
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\npet-avatar-h1-shadow: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\npet-avatar-h1-shadow: ${checks} PASS`);