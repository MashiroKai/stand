#!/usr/bin/env node
// recording-title-capsule.spec.mjs — 手机端「录音转写详情页」标题胶囊单行省略契约运行时闸。
//
// 作者裁定（2026-12-19 05:16）：「标题胶囊按哪条契约？ → 单行省略，改那条测试」。
// 共享 `.mobile-panel-capsule` 回到 pre-wave15 契约：固定 48 档高、display:block、
// white-space:nowrap、overflow:hidden、text-overflow:ellipsis；录音详情标题胶囊同走
// 该共享单行规则（#5415 的内层 `.mobile-panel-capsule-text` 两行 clamp 撤回）。
//
// 判据（真 Chromium，iPhone 档 390×844 与窄档 320×844 × 亮/暗）：
//   C1 单行契约：胶囊 white-space:nowrap + text-overflow:ellipsis + overflow:hidden，
//      固定 48 档高（长标题不撑高）、可见行 ≤ 1、纵向不溢出 sh <= ch + 1；横向溢出
//      仅允许带省略号（sw > cw + 1 且 text-overflow 不是 ellipsis 才失败）；
//   C2 不遮挡：胶囊底边 ≤ 下方第一个内容元素（.rm-detail 首件，状态行）顶边；
//   C3 完整与不拆行：DOM 文案逐字不丢（无手工省略号，视觉省略由 CSS 承担）；日期词元
//      「2026-12-19」不被拆行；390 档无展示内容越界；
//   C4 窄档（320）：胶囊不与右上动作胶囊相交（right ≤ actions.left），底边不越过首件；
//   C5 短标题：仍单行、48 档内高度、不越界；
//   N1 负控（改坏必红）：把单行契约规则解掉（height:auto + white-space:normal +
//      overflow:visible + text-overflow:clip）后，同一量尺必须翻红 —— C1 与 C2 至少各命中一次。
//
// 装置：visual-harness 离线外壳 + /api/recordings 桩（零端口、零生产数据）。
// 可选 RECORDING_CAPSULE_SHOTS=<dir> 落 390 亮/暗 + 320 + 短标题 + 负控截图。
//
// Run: node tests/recording-title-capsule.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const SHOT_DIR = process.env.RECORDING_CAPSULE_SHOTS || '';
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
const shot = (page, name) => (SHOT_DIR ? page.screenshot({ path: join(SHOT_DIR, `${name}.png`) }) : Promise.resolve());

const isCI = () => Boolean(process.env.CI || process.env.GITLAB_CI || process.env.GITHUB_ACTIONS);
const skip = (msg) => {
  if (isCI()) { console.error(`recording-title-capsule: FAIL (CI): ${msg}`); process.exit(1); }
  console.error(`recording-title-capsule: SKIP: ${msg} (exit 2 = environment, not red)`);
  process.exit(2);
};

const REC_ID = 'rec-long0001';
const TITLE_LONG = '录音 2026-12-19 00:11';
const LABEL_LONG = `${TITLE_LONG} · 00:29`;
/** 负控专用：解除单行契约后必然折成 ≥ 3 行的标题（证明闸对「无限变高」敏感）。 */
const TITLE_OVERFLOW = '录音 2026-12-19 00:11 产品周会讨论纪要';
const TITLE_SHORT = '会议纪要';

const mkApi = (title) => {
  const SUMMARY = {
    id: REC_ID, title,
    createdAtMs: 1797523860000, updatedAtMs: 1797523879000, status: 'completed', progress: 100, etaS: null,
    engineId: 'reng-07b3ea6a', engineName: 'Kai 自托管转写（MOSS）', usedBackupEngine: false,
    audioPath: 'recordings/a.wav', sourceUrl: null, mimeType: null, sizeBytes: 1440044, durationS: 29,
    error: null, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true },
    truncated: false, hotwords: [], projectId: 'stand', speakerCount: 1, segmentCount: 2,
  };
  const DETAIL = {
    ...SUMMARY,
    segments: [
      { start: 0, end: 2, speaker: 'S01', text: '哦，我现在就在测试一下，就是你这个识别的效果到底如何，好吧。' },
      { start: 2, end: 29, speaker: 'S01', text: '然后我就随便讲了一些事情。' },
    ],
    speakerNames: {}, autoNamedBy: {},
    speakerProfiles: [{ speaker: 'S01', speechS: 29, embeddingModel: 'campplus-54158b13', dims: 192 }],
    remoteTaskId: null, lastProbeOkMs: 1797523879000,
  };
  const ENGINE = {
    id: 'reng-07b3ea6a', name: 'Kai 自托管转写（MOSS）', protocol: 'openai',
    endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions', model: 'MOSS-Transcribe-Diarize',
    hasKey: true, appId: null, maxDurationS: null, timeoutS: 3600, ssdVersion: 200,
    createdAtMs: 1797295761878, role: 'default',
  };
  return {
    [`/api/recordings/${REC_ID}`]: { body: { ok: true, recording: DETAIL } },
    '/api/recordings': { body: { ok: true, recordings: [SUMMARY] } },
    '/api/recording-engines': { body: { ok: true, engines: [ENGINE], defaultEngineId: 'reng-07b3ea6a', backupEngineId: null, voiceprintThreshold: 0.6, voiceprintMinSpeechS: 30 } },
    '/api/voiceprints': { body: { ok: true, voiceprints: [], threshold: 0.6, minSpeechS: 30 } },
    '/api/projects': { body: { ok: true, projects: [{ name: 'stand', description: '主工程' }] } },
    '/api/stt/status': { body: { ok: true, configured: false } },
    '/api/plugins': { body: { ok: true, plugins: [] } },
  };
};

/** 页内探针：胶囊几何 + 计算样式 + 可见行读数 + 首件顶边 + 日期词元行盒。 */
const MEASURE = () => {
  const page = document.querySelector('.mobile-page[data-page="recording-detail"]');
  const cap = page?.querySelector('.mobile-panel-capsule');
  const textBox = cap?.querySelector('.mobile-panel-capsule-text') || cap;
  if (!page || !cap || !textBox) return { missing: true };
  const rc = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
  const capCS = getComputedStyle(cap);
  const cs = getComputedStyle(textBox);
  const lh = parseFloat(capCS.lineHeight) || parseFloat(cs.lineHeight) || 0;
  const box = rc(textBox);
  // 可见行：文本节点/词元的行盒按 top 聚类（容差 < 行高的一半，同行的 inline-block 词元
  // 基线差并作一行），只数落在文本盒可见高度内的行
  const range = document.createRange();
  range.selectNodeContents(textBox);
  const rects = [...range.getClientRects()].filter((x) => x.width > 0.5 && x.height > 0.5);
  const tol = Math.max(6, Math.min(18, lh * 0.4));
  const tops = [];
  for (const x of rects) {
    const t = Math.round(x.top);
    if (!tops.some((v) => Math.abs(v - t) <= tol)) tops.push(t);
  }
  const visibleLines = tops.filter((t) => t < box.b - 1).length;
  const dateTok = [...textBox.querySelectorAll('.rm-cap-tok')].find((sp) => /^\d{4}-\d{2}-\d{2}$/.test(sp.textContent || ''));
  const dateStyle = dateTok ? getComputedStyle(dateTok) : null;
  const dateBox = dateTok ? rc(dateTok) : null;
  const first = page.querySelector('.rm-detail')?.firstElementChild;
  const actions = page.querySelector('.mobile-panel-actions');
  return {
    missing: false,
    text: (cap.textContent || '').trim(),
    cap: rc(cap),
    box,
    lineHeight: lh,
    lines: visibleLines,
    sw: cap.scrollWidth,
    cw: cap.clientWidth,
    sh: cap.scrollHeight,
    ch: cap.clientHeight,
    capCS: { whiteSpace: capCS.whiteSpace, textOverflow: capCS.textOverflow, overflow: capCS.overflow, display: capCS.display, height: capCS.height },
    dateTok: dateTok ? { display: dateStyle.display, h: dateBox.h } : null,
    first: first ? { cls: String(first.className), ...rc(first) } : null,
    actions: actions ? rc(actions) : null,
    innerH: textBox.clientHeight,
    vw: window.innerWidth,
  };
};

/** 判据（返回失败串数组）：C1 单行省略契约 + C2 不遮挡 + C3 不拆行。 */
function clampFailures(m, { width, requireDateAtomic = true } = {}) {
  const f = [];
  if (!m || m.missing) return ['量不到标题胶囊（.mobile-panel-capsule / 文本盒缺失）'];
  // C1 单行契约：nowrap + ellipsis + hidden + 固定 48 档高（长标题不撑高）
  if (m.capCS.whiteSpace !== 'nowrap') f.push(`C1 胶囊未单行 nowrap（white-space=${m.capCS.whiteSpace}）`);
  if (m.capCS.textOverflow !== 'ellipsis') f.push(`C1 胶囊缺省略号（text-overflow=${m.capCS.textOverflow}）`);
  if (m.capCS.overflow !== 'hidden') f.push(`C1 胶囊 overflow=${m.capCS.overflow} !== hidden`);
  if (m.cap.h < 46.5 || m.cap.h > 50.5) f.push(`C1 胶囊高度 ${m.cap.h.toFixed(1)} 非固定 48 档（长标题撑高）`);
  if (m.lines > 1) f.push(`C1 标题胶囊可见行 ${m.lines} > 1`);
  if (m.sh > m.ch + 1) f.push(`C1 胶囊纵向溢出 sh=${m.sh} ch=${m.ch}`);
  if (m.sw > m.cw + 1 && m.capCS.textOverflow !== 'ellipsis') {
    f.push(`C1 胶囊横向溢出但无省略号 sw=${m.sw} cw=${m.cw} text-overflow=${m.capCS.textOverflow}`);
  }
  if (!m.first) f.push('C2 量不到首件内容元素');
  else if (m.cap.b > m.first.t + 0.5) f.push(`C2 胶囊底边 ${m.cap.b.toFixed(1)} 越过首件 ${m.first.cls} 顶边 ${m.first.t.toFixed(1)}`);
  if (m.cap.l < 0 || m.cap.r > m.vw) f.push(`C2 胶囊横向越界 left=${m.cap.l.toFixed(1)} right=${m.cap.r.toFixed(1)} vw=${m.vw}`);
  if (width <= 320 && m.actions && m.cap.r > m.actions.l + 0.5) {
    f.push(`C4 窄档胶囊右缘 ${m.cap.r.toFixed(1)} 与动作胶囊左缘 ${m.actions.l.toFixed(1)} 相交`);
  }
  if (requireDateAtomic && m.dateTok) {
    if (m.dateTok.display === 'inline-block' && m.dateTok.h > m.lineHeight + 2) {
      f.push(`C3 日期词元被拆行（行盒高 ${m.dateTok.h.toFixed(1)} > 行高 ${m.lineHeight}）`);
    }
  }
  return f;
}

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

async function openDetail(browser, { width, theme, title }) {
  const s = await createSession(browser, {
    width, height: 844, isMobile: true, hasTouch: true, colorScheme: theme, apiStubs: mkApi(title),
  });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 500);
  await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
  await settle(s.page, 250);
  await s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]').click();
  await settle(s.page, 500);
  await s.page.locator(`.mobile-page[data-page="recordings"] [data-rm-open="${REC_ID}"]`).click();
  await s.page.waitForSelector('.mobile-page[data-page="recording-detail"].live .mobile-panel-capsule', { timeout: 10000 });
  await settle(s.page, 500);
  return s;
}

let mod;
try { ({ mod } = loadPlaywright()); } catch (e) { skip(String(e.message).split('\n')[0]); }
let browser;
try { ({ browser } = await launchBrowser(mod)); } catch (e) { skip(String(e.message).split('\n')[0]); }

// 解除单行省略契约的「改坏」样式（负控 N1）：回到折行自然增高 + 无省略号
const BREAK_CLAMP_CSS = `
  body.mobile-layer .mobile-panel-capsule {
    height: auto !important;
    min-height: var(--band-d, 48px) !important;
    padding: 10px var(--ds-space-4) !important;
    display: block !important;
    white-space: normal !important;
    overflow: visible !important;
    text-overflow: clip !important;
    line-height: 1.35 !important;
  }
`;

try {
  // ── C1–C3：390 档长标题（亮/暗）—— 作者报障的精确形态 ────────────────────
  for (const theme of ['dark', 'light']) {
    const s = await openDetail(browser, { width: 390, theme, title: TITLE_LONG });
    const m = await s.page.evaluate(MEASURE);
    await shot(s.page, `capsule-390-long-${theme}`);
    const fs = clampFailures(m, { width: 390 });
    ok(`390/${theme} 长标题：单行省略 + 固定 48 档 + 不遮挡 + 日期词元不拆`, fs.length === 0, fs.join(' ; ') || JSON.stringify({ lines: m.lines, capH: +m.cap.h.toFixed(1), capB: +m.cap.b.toFixed(1), firstT: m.first && +m.first.t.toFixed(1), sw: m.sw, cw: m.cw, sh: m.sh, ch: m.ch }));
    ok(`390/${theme} 长标题文案逐字完整（DOM 无手工省略号）`, m.text === LABEL_LONG, `实测 "${m.text}"`);
    ok(`390/${theme} 首件是状态行且完整在胶囊下方`, !!m.first && /rm-dstatus/.test(m.first.cls) && m.first.t >= m.cap.b - 0.5, JSON.stringify({ cls: m.first && m.first.cls, t: m.first && +m.first.t.toFixed(1) }));
    ok(`390/${theme} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
    await s.close();
  }

  // ── C4：320 窄档（同长标题；胶囊不得与右动作胶囊相交 / 不压首件）───────────
  {
    const s = await openDetail(browser, { width: 320, theme: 'dark', title: TITLE_LONG });
    const m = await s.page.evaluate(MEASURE);
    await shot(s.page, 'capsule-320-long-dark');
    const fs = clampFailures(m, { width: 320, requireDateAtomic: false });
    ok('320 长标题：单行省略 + 固定 48 档 + 不与动作胶囊相交 + 不遮挡', fs.length === 0, fs.join(' ; ') || JSON.stringify({ lines: m.lines, capR: +m.cap.r.toFixed(1), actionsL: m.actions && +m.actions.l.toFixed(1), capB: +m.cap.b.toFixed(1), firstT: m.first && +m.first.t.toFixed(1) }));
    await s.close();
  }

  // ── C5：短标题（仍单行、48 档、不遮挡）─────────────────────────────────────
  {
    const s = await openDetail(browser, { width: 390, theme: 'dark', title: TITLE_SHORT });
    const m = await s.page.evaluate(MEASURE);
    await shot(s.page, 'capsule-390-short-dark');
    const fs = clampFailures(m, { width: 390 });
    ok('390 短标题：单行 48 档 + 不遮挡', fs.length === 0 && m.lines === 1 && m.cap.h <= 50.5, fs.join(' ; ') || JSON.stringify({ lines: m.lines, capH: +m.cap.h.toFixed(1) }));
    ok('390 短标题文案完整', m.text === `${TITLE_SHORT} · 00:29`, `实测 "${m.text}"`);
    await s.close();
  }

  // ── N1：负控（改坏必红）—— 解掉单行契约后同一量尺必须翻红 ────────────────
  {
    const s = await openDetail(browser, { width: 390, theme: 'dark', title: TITLE_OVERFLOW });
    const before = await s.page.evaluate(MEASURE);
    const fsBefore = clampFailures(before, { width: 390 });
    ok('N1 负控前：超长标题在单行契约下仍绿', fsBefore.length === 0, fsBefore.join(' ; '));
    await s.page.addStyleTag({ content: BREAK_CLAMP_CSS });
    await settle(s.page, 200);
    const after = await s.page.evaluate(MEASURE);
    await shot(s.page, 'capsule-neg-control-broken-dark');
    const fsAfter = clampFailures(after, { width: 390 });
    ok('N1 负控“改坏”：C1 单行省略契约翻红', fsAfter.some((x) => x.startsWith('C1')), fsAfter.join(' ; ') || JSON.stringify({ lines: after.lines, capH: +after.cap.h.toFixed(1), ws: after.capCS.whiteSpace, to: after.capCS.textOverflow }));
    ok('N1 负控“改坏”：C2 遮挡翻红（胶囊底边越过首件）', fsAfter.some((x) => x.startsWith('C2')), fsAfter.join(' ; ') || JSON.stringify({ capB: +after.cap.b.toFixed(1), firstT: after.first && +after.first.t.toFixed(1) }));
    await s.close();
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\nrecording-title-capsule: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\nrecording-title-capsule: ${checks} PASS`);
