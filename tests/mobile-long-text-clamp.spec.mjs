#!/usr/bin/env node
// mobile-long-text-clamp.spec.mjs — 手机端长文本面高度不变量常驻闸（#5459 第二/五步）。
//
// 作者裁定 2026-12-19 05:16：标题胶囊回到「单行省略」契约；#5459 第二步回滚 12-17
// 第 15 波（8e8233a7b）删掉的 pre-wave15 钳制声明。本 spec 把当时的手工探针固化：
// 在长标题（英文长句 / 60 字中文）与长预览夹具下断言关键面高度不变量：
//   · 后台任务详情 / 录音文稿详情标题胶囊：white-space:nowrap + text-overflow:ellipsis
//     + overflow:hidden，高度不超过 48 档（48.5 容差），单行可见、纵向不溢出
//     sh <= ch + 1，DOM 文本完整（无手工省略号），不遮挡下方首件内容；
//   · 消息列表：bot 会话行 / 好友会话行高度 = pre-wave15 实测 44px（±1.5），长标题/
//     长预览单行 nowrap+ellipsis+hidden，不折行撑高；
//   · 聊天长段落消息：气泡高度 = pre-wave15 实测（390: ai 443.5 / user 546.9；
//     320: ai 548.9 / user 731.3，±2），完整保留不裁切。
//
// 装置：scripts/lib/visual-harness.mjs 离线外壳（零端口、零生产数据）。
// Run: node tests/mobile-long-text-clamp.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const isCI = () => Boolean(process.env.CI || process.env.GITLAB_CI || process.env.GITHUB_ACTIONS);
const skip = (msg) => {
  if (isCI()) { console.error(`mobile-long-text-clamp: FAIL (CI): ${msg}`); process.exit(1); }
  console.error(`mobile-long-text-clamp: SKIP: ${msg} (exit 2 = environment, not red)`);
  process.exit(2);
};

const LONG_EN = 'Start isolated instance from worktree root to serve built web-dist and verify long title';
const LONG_ZH = '录音转写超长中文标题用于验证顶部标题胶囊在窄屏下是否会被无限撑高并遮挡下方状态行这是一条回归测试标题文本';
const LONG_PREVIEW = '这是一条非常长的会话预览文本，用于验证消息列表行在长预览下是否被撑高，包含 English words and more text to overflow the row width 以及更多中文内容';
const LONG_PARAGRAPH = '这是一段用于测量聊天长段落消息行高的长文本，包含中文与 English words 混排，重复多次以形成多行段落。'.repeat(6);
const CLOCK = 1793940000000;

const REC_EN = {
  id: 'rec-en', title: LONG_EN,
  createdAtMs: CLOCK - 60000, updatedAtMs: CLOCK, status: 'completed', progress: 100, etaS: null,
  engineId: 'reng-07b3ea6a', engineName: 'Kai 自托管转写（MOSS）', usedBackupEngine: false,
  audioPath: 'recordings/a.wav', sourceUrl: null, mimeType: null, sizeBytes: 1440044, durationS: 45,
  error: null, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true },
  truncated: false, hotwords: [], projectId: 'stand', speakerCount: 2, segmentCount: 2,
};
const REC_ZH = { ...REC_EN, id: 'rec-zh', title: LONG_ZH };
const SEGMENTS = [
  { start: 0, end: 12, speaker: 'S01', text: '第一段第一句话。' },
  { start: 13, end: 25, speaker: 'S02', text: '第二段回答。' },
];
const detailOf = (rec) => ({
  ...rec, segments: SEGMENTS, speakerNames: {}, autoNamedBy: {},
  speakerProfiles: [{ speaker: 'S01', speechS: 36, embeddingModel: 'campplus-54158b13', dims: 192 }],
  remoteTaskId: null, lastProbeOkMs: CLOCK,
});
const ENGINE = {
  id: 'reng-07b3ea6a', name: 'Kai 自托管转写（MOSS）', protocol: 'openai',
  endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions', model: 'MOSS-Transcribe-Diarize',
  hasKey: true, appId: null, maxDurationS: null, timeoutS: 3600, ssdVersion: 200,
  createdAtMs: CLOCK, role: 'default',
};
const REC_API = {
  '/api/recordings/rec-en': { body: { ok: true, recording: detailOf(REC_EN) } },
  '/api/recordings/rec-zh': { body: { ok: true, recording: detailOf(REC_ZH) } },
  '/api/recordings': { body: { ok: true, recordings: [REC_EN, REC_ZH] } },
  '/api/recording-engines': { body: { ok: true, engines: [ENGINE], defaultEngineId: 'reng-07b3ea6a', backupEngineId: null, voiceprintThreshold: 0.6, voiceprintMinSpeechS: 30 } },
  '/api/voiceprints': { body: { ok: true, voiceprints: [], threshold: 0.6, minSpeechS: 30 } },
  '/api/projects': { body: { ok: true, projects: [{ name: 'stand', description: '主工程' }] } },
  '/api/stt/status': { body: { ok: true, configured: false } },
  '/api/plugins': { body: { ok: true, plugins: [] } },
  '/api/neblink/status': { body: { loggedIn: false, device: null, peers: [] } },
  '/api/nf-authcheck': { status: 204 },
};
const BGT_API = {
  '/api/bg-tasks/t-bg-en/output': { body: { taskId: 't-bg-en', status: 'running', totalBytes: 0, totalLines: 0, truncated: false, output: '', nextOffset: 0, exitCode: null, kind: 'local' } },
  '/api/bg-tasks/t-bg-zh/output': { body: { taskId: 't-bg-zh', status: 'running', totalBytes: 0, totalLines: 0, truncated: false, output: '', nextOffset: 0, exitCode: null, kind: 'local' } },
  '/api/background': { body: { tasks: [] } },
  '/api/neblink/status': { body: { loggedIn: false, device: null, peers: [] } },
  '/api/nf-authcheck': { status: 204 },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
};
const SESSIONS_LONG = [
  { id: 'root-main', name: 'Nebula', agentName: 'Nebula', updatedAt: CLOCK - 10000 },
  { id: 'bot-long', name: LONG_EN, sessionKind: 'bot', lastPreview: LONG_PREVIEW, lastMessageAt: CLOCK - 1000, updatedAt: CLOCK - 1000 },
  { id: 'temp-long', name: LONG_ZH, sessionKind: 'temp', lastPreview: LONG_PREVIEW, lastMessageAt: CLOCK - 2000, updatedAt: CLOCK - 2000 },
];
const FRIEND_SEED = {
  self: { userId: 'me', neblinkId: 'me@example.com', name: '我自己' },
  users: [], friends: [
    { userId: 'u1', neblinkId: 'row1', name: LONG_EN, avatarUrl: '', since: CLOCK - 86400000 },
    { userId: 'u2', neblinkId: 'row2', name: LONG_ZH, avatarUrl: '', since: CLOCK - 86400000 },
  ], incoming: [], outgoing: [],
  conversations: [
    { conversationId: 'c1', friend: { userId: 'u1', name: LONG_EN }, lastMessage: { id: 1, senderId: 'u1', kind: 'text', body: LONG_PREVIEW, createdAt: CLOCK - 60000 }, unreadCount: 0 },
    { conversationId: 'c2', friend: { userId: 'u2', name: LONG_ZH }, lastMessage: { id: 2, senderId: 'u2', kind: 'text', body: LONG_PREVIEW, createdAt: CLOCK - 120000 }, unreadCount: 0 },
  ],
  messages: {}, groups: [], groupInvites: [], groupMembers: {},
};
const MSG_API = {
  '/api/conversations': { body: [] },
  '/api/friends': { body: { friends: [], incoming: [], outgoing: [] } },
  '/api/groups': { body: [] },
  '/api/groups/invites': { body: { incoming: [] } },
  '/api/sessions': { body: { sessions: SESSIONS_LONG, activeId: 'root-main' } },
  '/api/plugins': { body: { plugins: [], rejected: [] } },
  '/api/neblink/status': { body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] } },
  '/api/nf-authcheck': { status: 204 },
};
const CHAT_MESSAGES = [
  { type: 'user', text: '短用户消息', timestamp: CLOCK - 20000 },
  { type: 'ai', text: LONG_PARAGRAPH, timestamp: CLOCK - 10000 },
  { type: 'user', text: LONG_PARAGRAPH, timestamp: CLOCK - 5000 },
];

/** 页内探针：胶囊/文本盒/行元素几何与计算样式（与手工探针 probe-clamp.mjs 同口径）。 */
const MEASURE_FN = (spec) => {
  const pick = (el, textSel) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const tb = textSel ? el.querySelector(textSel) : null;
    let lines = 0;
    try {
      const target = tb || el;
      const range = document.createRange();
      range.selectNodeContents(target);
      const rects = [...range.getClientRects()].filter((x) => x.height > 0.5 && x.width > 0);
      const tops = new Map();
      for (const x of rects) { const k = Math.round(x.top * 2) / 2; tops.set(k, (tops.get(k) || 0) + x.height); }
      lines = tops.size;
    } catch { /* ignore */ }
    return {
      rect: { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) },
      lines,
      cls: String(el.className || el.id || '').trim(),
      text: (el.textContent || '').trim(),
      display: cs.display,
      whiteSpace: cs.whiteSpace,
      overflow: cs.overflow,
      textOverflow: cs.textOverflow,
      height: cs.height,
      lineHeight: cs.lineHeight,
      fontSize: cs.fontSize,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  };
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const base = {
    vw: window.innerWidth,
    capsule: pick(spec.capsule ? q(spec.capsule) : null, '.mobile-panel-capsule-text'),
    extras: Object.fromEntries((spec.extras || []).map(([name, sel]) => [name, pick(q(sel), null)])),
    extraLists: Object.fromEntries((spec.extraLists || []).map(([name, sel]) => [name, qa(sel).slice(0, 8).map((el) => pick(el, null))])),
  };
  if (spec.bgTaskCapsule) base.bgCapsule = pick(q('.bgt-overlay .mobile-panel-capsule'), null);
  return base;
};

let failures = [];
let checks = 0;
function ok(name, cond, detail = '') {
  checks += 1;
  if (!cond) {
    failures.push(`${name}${detail ? ' :: ' + detail : ''}`);
    console.error(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
  } else {
    console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
  }
}

/** 单行省略胶囊契约（作者裁定 2026-12-19 05:16）：固定 48 档高、单行、ellipsis、不遮挡。 */
function assertCapsule(tag, cap, { bodyTop = null, actions = null, width = 0, fullText = null } = {}) {
  if (!cap) { ok(`${tag} 胶囊存在`, false, 'capsule not found'); return; }
  const why = [];
  if (cap.whiteSpace !== 'nowrap') why.push(`whiteSpace=${cap.whiteSpace}`);
  if (cap.textOverflow !== 'ellipsis') why.push(`textOverflow=${cap.textOverflow}`);
  if (cap.overflow !== 'hidden') why.push(`overflow=${cap.overflow}`);
  if (cap.rect.h > 48.5) why.push(`高度 ${cap.rect.h} > 48 档`);
  if (cap.rect.h < 46.5) why.push(`高度 ${cap.rect.h} < 48 档`);
  if (cap.lines > 1) why.push(`可见行 ${cap.lines} > 1`);
  if (cap.scrollHeight > cap.clientHeight + 1) why.push(`纵向溢出 sh=${cap.scrollHeight} ch=${cap.clientHeight}`);
  if (cap.scrollWidth > cap.clientWidth + 1 && cap.textOverflow !== 'ellipsis') why.push(`横向溢出无省略号 sw=${cap.scrollWidth} cw=${cap.clientWidth}`);
  if (cap.text.includes('…') || cap.text.includes('...')) why.push('DOM 文本含手工省略号');
  if (fullText && !cap.text.includes(fullText)) why.push(`DOM 文本不完整: "${cap.text.slice(0, 40)}"`);
  if (bodyTop != null && cap.rect.bottom > bodyTop + 0.5) why.push(`胶囊底边 ${cap.rect.bottom} 越过内容首件 ${bodyTop}`);
  if (actions && width <= 320 && cap.rect.right > actions.rect.x + 0.5) why.push(`窄档胶囊右缘 ${cap.rect.right} 与动作胶囊左缘 ${actions.rect.x} 相交`);
  ok(`${tag} 胶囊单行省略契约（高≤48 档 / nowrap / ellipsis / 不遮挡）`, why.length === 0,
    why.join(' ; ') || JSON.stringify({ h: cap.rect.h, lines: cap.lines, sw: cap.scrollWidth, cw: cap.clientWidth }));
}

async function scenarioBgTask(browser, vp) {
  const tasks = [
    { taskId: 't-bg-en', description: LONG_EN, status: 'running', startedAt: CLOCK - 120000, sessionId: 'root-main', kind: 'local', origin: 'nebula', originLabel: 'Nebula' },
    { taskId: 't-bg-zh', description: LONG_ZH, status: 'running', startedAt: CLOCK - 120000, sessionId: 'root-main', kind: 'local', origin: 'nebula', originLabel: 'Nebula' },
  ];
  const session = await createSession(browser, {
    width: vp.width, height: vp.height, colorScheme: vp.theme, isMobile: true, hasTouch: true, clock: CLOCK, apiStubs: BGT_API,
  });
  try {
    const page = session.page;
    await session.boot({ config: { llm: { providers: {} }, features: { friends: false } }, sessionId: 'root-main', sessions: [{ id: 'root-main', name: 'Nebula', agentName: 'Nebula' }], messages: [] });
    await session.frame({ type: 'activeBgTasks', tasks: { 'root-main': tasks } });
    await settle(page, 400);
    for (const [tag, fullText, taskId] of [['en', LONG_EN, 't-bg-en'], ['zh', LONG_ZH, 't-bg-zh']]) {
      await page.evaluate(({ taskId }) => {
        const ind = document.getElementById('bgagent-indicator');
        if (ind) ind.click();
        const row = document.querySelector(`.bg-task-row[data-task-id="${taskId}"]`);
        if (row) row.click();
      }, { taskId });
      const opened = await page.waitForSelector('.bgt-overlay', { timeout: 8000 }).then(() => true).catch(() => false);
      const label = `bgTask ${vp.width}x${vp.height}/${vp.theme}/${tag}`;
      if (!opened) { ok(`${label} 详情打开`, false, 'bgt-overlay did not open'); continue; }
      await settle(page, 800);
      const m = await page.evaluate(MEASURE_FN, {
        bgTaskCapsule: true,
        extras: [['body', '.bgt-overlay .bgt-body'], ['back', '.bgt-overlay .mfs-back']],
      });
      assertCapsule(label, m.bgCapsule, {
        bodyTop: m.extras.body ? m.extras.body.rect.y : null,
        width: vp.width,
        fullText: null,
      });
      ok(`${label} DOM 文本完整（无手工省略号）`, !!m.bgCapsule && m.bgCapsule.text.length > 0 && !m.bgCapsule.text.includes('…') && !m.bgCapsule.text.includes('...'),
        m.bgCapsule ? `"${m.bgCapsule.text.slice(0, 50)}"` : 'missing');
      await page.evaluate(() => {
        const back = document.querySelector('.bgt-overlay .mfs-back');
        if (back) back.click();
        else { const ov = document.querySelector('.bgt-overlay'); if (ov) ov.remove(); }
      });
      await settle(page, 350);
    }
  } finally { await session.close(); }
}

async function scenarioRecording(browser, vp) {
  const session = await createSession(browser, {
    width: vp.width, height: vp.height, colorScheme: vp.theme, isMobile: true, hasTouch: true, clock: CLOCK, apiStubs: REC_API,
  });
  try {
    const page = session.page;
    await session.boot({ config: { llm: { providers: {} }, features: { friends: false } }, sessionId: 'root-main', sessions: [{ id: 'root-main', name: 'Nebula', agentName: 'Nebula' }], messages: [] });
    await settle(page, 300);
    await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    await settle(page, 350);
    const recRow = page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]');
    if (await recRow.count() === 0) { ok(`recording ${vp.width} 入口存在`, false, 'no recordings hub row'); return; }
    await recRow.click();
    await settle(page, 550);
    for (const [tag, id, fullText] of [['en', 'rec-en', LONG_EN], ['zh', 'rec-zh', LONG_ZH]]) {
      await page.locator(`.mobile-page[data-page="recordings"] [data-rm-open="${id}"]`).click();
      await page.waitForSelector('.mobile-page[data-page="recording-detail"].live', { timeout: 10000 });
      await settle(page, 600);
      const m = await page.evaluate(MEASURE_FN, {
        capsule: '.mobile-page[data-page="recording-detail"].live .mobile-panel-capsule',
        extras: [['firstBody', '.mobile-page[data-page="recording-detail"].live .rm-detail > *'], ['actions', '.mobile-page[data-page="recording-detail"].live .mobile-panel-actions']],
      });
      const label = `recording ${vp.width}x${vp.height}/${vp.theme}/${tag}`;
      assertCapsule(label, m.capsule, {
        bodyTop: m.extras.firstBody ? m.extras.firstBody.rect.y : null,
        actions: m.extras.actions,
        width: vp.width,
        fullText,
      });
      await page.locator('.mobile-page[data-page="recording-detail"].live .mobile-back-btn').first().click();
      await settle(page, 450);
    }
  } finally { await session.close(); }
}

async function scenarioMessages(browser, vp) {
  const session = await createSession(browser, {
    width: vp.width, height: vp.height, colorScheme: vp.theme, isMobile: true, hasTouch: true, clock: CLOCK, apiStubs: MSG_API,
  });
  try {
    const page = session.page;
    await page.addInitScript((seed) => {
      try { localStorage.setItem('fm_api_mock', '1'); localStorage.setItem('fm_api_mock_seed', JSON.stringify(seed)); } catch { /* ignore */ }
    }, FRIEND_SEED);
    await session.boot({ config: { llm: { providers: {} }, features: { friends: true } }, sessionId: 'root-main', sessions: SESSIONS_LONG, messages: [] });
    await settle(page, 500);
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await page.waitForSelector('.mobile-page[data-page="messages"].live', { timeout: 10000 });
    await settle(page, 900);
    const m = await page.evaluate(MEASURE_FN, {
      extraLists: [
        ['botConvRows', '.mobile-page[data-page="messages"].live .bot-conv-row'],
        ['botConvNames', '.mobile-page[data-page="messages"].live .bot-conv-row .bot-conv-name'],
        ['botConvSubs', '.mobile-page[data-page="messages"].live .bot-conv-row .bot-conv-sub'],
        ['fmConvRows', '.mobile-page[data-page="messages"].live .fm-conv-row:not(.bot-conv-row)'],
        ['fmRowNames', '.mobile-page[data-page="messages"].live .fm-conv-row:not(.bot-conv-row) .fm-row-name'],
      ],
    });
    const label = `messages ${vp.width}x${vp.height}/${vp.theme}`;
    const botRows = m.extraLists.botConvRows || [];
    const fmRows = m.extraLists.fmConvRows || [];
    ok(`${label} 夹具行存在（bot=${botRows.length} friend=${fmRows.length}）`, botRows.length >= 2 && fmRows.length >= 2, JSON.stringify({ bot: botRows.length, fm: fmRows.length }));
    ok(`${label} bot 会话行高 = pre-wave15 44px（长标题+长预览不撑高）`,
      botRows.length > 0 && botRows.every((r) => r && Math.abs(r.rect.h - 44) <= 1.5),
      JSON.stringify(botRows.map((r) => r && r.rect.h)));
    ok(`${label} 好友会话行高 = pre-wave15 44px（长标题+长预览不撑高）`,
      fmRows.length > 0 && fmRows.every((r) => r && Math.abs(r.rect.h - 44) <= 1.5),
      JSON.stringify(fmRows.map((r) => r && r.rect.h)));
    const names = [...(m.extraLists.botConvNames || []), ...(m.extraLists.fmRowNames || [])].filter(Boolean);
    ok(`${label} 会话行长标题单行 nowrap+ellipsis+hidden 不折行`,
      names.length > 0 && names.every((n) => n.whiteSpace === 'nowrap' && n.textOverflow === 'ellipsis' && n.overflow === 'hidden' && n.scrollHeight <= n.clientHeight + 1),
      JSON.stringify(names.map((n) => ({ ws: n.whiteSpace, to: n.textOverflow, ov: n.overflow, h: n.rect.h }))));
    const subs = (m.extraLists.botConvSubs || []).filter(Boolean);
    ok(`${label} bot 会话行长预览单行 nowrap+ellipsis+hidden`,
      subs.length > 0 && subs.every((s) => s.whiteSpace === 'nowrap' && s.textOverflow === 'ellipsis' && s.overflow === 'hidden' && s.scrollHeight <= s.clientHeight + 1),
      JSON.stringify(subs.map((s) => ({ ws: s.whiteSpace, to: s.textOverflow, ov: s.overflow, h: s.rect.h }))));
  } finally { await session.close(); }
}

async function scenarioChat(browser, vp) {
  const sessions = [
    { id: 'root-main', name: 'Nebula', agentName: 'Nebula', updatedAt: CLOCK - 10000 },
    { id: 'chat-root', name: 'root', agentName: 'Nebula', sessionKind: 'bot', lastPreview: '短预览', lastMessageAt: CLOCK, updatedAt: CLOCK },
  ];
  const session = await createSession(browser, {
    width: vp.width, height: vp.height, colorScheme: vp.theme, isMobile: true, hasTouch: true, clock: CLOCK,
    apiStubs: { ...MSG_API, '/api/sessions': { body: { sessions, activeId: 'root-main' } } },
  });
  try {
    const page = session.page;
    await page.addInitScript((seed) => {
      try { localStorage.setItem('fm_api_mock', '1'); localStorage.setItem('fm_api_mock_seed', JSON.stringify(seed)); } catch { /* ignore */ }
    }, FRIEND_SEED);
    await session.boot({ config: { llm: { providers: {} }, features: { friends: true } }, sessionId: 'chat-root', sessions, messages: CHAT_MESSAGES });
    await settle(page, 500);
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await page.waitForSelector('.mobile-page[data-page="messages"].live', { timeout: 10000 });
    await settle(page, 700);
    const row = page.locator('.mobile-page[data-page="messages"].live .bot-conv-row[data-session-id="chat-root"]');
    if (await row.count() > 0) await row.first().click();
    else {
      const anyRow = page.locator('.mobile-page[data-page="messages"].live .bot-conv-row').first();
      if (await anyRow.count() > 0) await anyRow.click();
    }
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(250);
      const answered = await page.evaluate((msgs) => {
        const sent = window.__wsSent || [];
        const last = [...sent].reverse().find((f) => f && f.type === 'getHistory' && !f.__clampAnswered);
        if (!last) return false;
        last.__clampAnswered = true;
        window.__wsMock?.onmessage?.({ data: JSON.stringify({ type: 'historyPage', sessionId: last.sessionId || 'chat-root', messages: msgs, hasMore: false, offset: 0, ...(last.requestId ? { requestId: last.requestId } : {}) }) });
        return true;
      }, CHAT_MESSAGES);
      if (answered) await settle(page, 400);
    }
    await page.waitForFunction(() => document.querySelectorAll('#main .bubble.ai').length > 0, null, { timeout: 8000 }).catch(() => {});
    await settle(page, 700);
    const m = await page.evaluate(() => {
      const measure = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { h: +r.height.toFixed(1), w: +r.width.toFixed(1), overflowY: cs.overflowY, webkitLineClamp: cs.getPropertyValue('-webkit-line-clamp').trim() || 'none' };
      };
      const ai = [...document.querySelectorAll('#main .bubble.ai')].sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0];
      const user = [...document.querySelectorAll('#main .bubble.user')].sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0];
      return { aiLong: measure(ai), userLong: measure(user), aiCount: document.querySelectorAll('#main .bubble.ai').length };
    });
    const label = `chat ${vp.width}x${vp.height}/${vp.theme}`;
    const exp = vp.width <= 320 ? { ai: 548.9, user: 731.3 } : { ai: 443.5, user: 546.9 };
    ok(`${label} 长段落气泡完整保留（ai 高 ≈ pre-wave15 ${exp.ai}px）`,
      !!m.aiLong && Math.abs(m.aiLong.h - exp.ai) <= 2 && m.aiLong.webkitLineClamp === 'none',
      JSON.stringify(m.aiLong));
    ok(`${label} 长段落气泡完整保留（user 高 ≈ pre-wave15 ${exp.user}px）`,
      !!m.userLong && Math.abs(m.userLong.h - exp.user) <= 2 && m.userLong.webkitLineClamp === 'none',
      JSON.stringify(m.userLong));
  } finally { await session.close(); }
}

let mod;
try { ({ mod } = loadPlaywright()); } catch (e) { skip(String(e.message).split('\n')[0]); }
let browser;
try { ({ browser } = await launchBrowser(mod)); } catch (e) { skip(String(e.message).split('\n')[0]); }

try {
  for (const vp of [
    { width: 390, height: 844, theme: 'dark' },
    { width: 390, height: 844, theme: 'light' },
    { width: 320, height: 568, theme: 'dark' },
    { width: 320, height: 568, theme: 'light' },
  ]) {
    await scenarioBgTask(browser, vp);
    await scenarioRecording(browser, vp);
    await scenarioMessages(browser, vp);
    await scenarioChat(browser, vp);
    console.log(`[mobile-long-text-clamp] ${vp.width}x${vp.height}/${vp.theme} done`);
  }
} finally { await browser.close(); }

if (failures.length) {
  console.error(`\nmobile-long-text-clamp: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\nmobile-long-text-clamp: ${checks} PASS`);
