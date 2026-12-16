// recording-panel-ui.spec.mjs — 录音面板前端真渲染覆盖（静态树桩，零端口，不连 6138）。
//
// 覆盖：电脑端入口/侧栏（引擎胶囊/搜索/直录/导入/项目选择器）；文稿页点句跳播起点、
// 说话人卡与声纹窗不露技术参数（阈值输入/模型名/维度）；手机端工作台录音行/列表/
// 详情/直录/项目选择器/说话人底卡。可选 RECORDING_UI_SHOTS=<dir> 落亮/暗截图。
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import {
  loadPlaywright, launchBrowser, createSession, settle,
} from '../scripts/lib/visual-harness.mjs';

const SHOT_DIR = process.env.RECORDING_UI_SHOTS || '';
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
const shot = (page, name) => (SHOT_DIR ? page.screenshot({ path: join(SHOT_DIR, `${name}.png`) }) : Promise.resolve());

let checks = 0;
function ok(name, cond, detail = '') {
  if (!cond) {
    console.error(`FAIL ${name} :: ${detail}`);
    process.exitCode = 1;
    throw new Error(name);
  }
  checks += 1;
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

const SEGMENTS = [
  { start: 0, end: 12, speaker: 'S01', text: '第一段第一句话。' },
  { start: 3, end: 12, speaker: 'S01', text: '第一段第二句话。' },
  { start: 13, end: 25, speaker: 'S02', text: '第二段回答。' },
];
const SUMMARY = {
  id: 'rec-8eff4aea', title: '上线验证 2026-12-15 #5 真实双人对话 45s（勿删）',
  createdAtMs: 1797295762521, updatedAtMs: 1797295770671, status: 'completed', progress: 100, etaS: null,
  engineId: 'reng-07b3ea6a', engineName: 'Kai 自托管转写（MOSS）', usedBackupEngine: false,
  audioPath: 'recordings/a.wav', sourceUrl: null, mimeType: null, sizeBytes: 1440044, durationS: 45,
  error: null, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true },
  truncated: false, hotwords: [], projectId: 'stand', speakerCount: 2, segmentCount: 3,
};
const DETAIL = {
  ...SUMMARY, segments: SEGMENTS, speakerNames: {}, autoNamedBy: {},
  speakerProfiles: [
    { speaker: 'S01', speechS: 36, embeddingModel: 'campplus-54158b13', dims: 192 },
    { speaker: 'S02', speechS: 6, embeddingModel: 'campplus-54158b13', dims: 192 },
  ],
  remoteTaskId: null, lastProbeOkMs: 1797295770671,
};
const ENGINE = {
  id: 'reng-07b3ea6a', name: 'Kai 自托管转写（MOSS）', protocol: 'openai',
  endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions', model: 'MOSS-Transcribe-Diarize',
  hasKey: true, appId: null, maxDurationS: null, timeoutS: 3600, ssdVersion: 200,
  createdAtMs: 1797295761878, role: 'default',
};
const API = {
  '/api/recordings/rec-8eff4aea': { body: { ok: true, recording: DETAIL } },
  '/api/recordings/import': { body: { ok: true, recording: SUMMARY } },
  '/api/recordings': { body: { ok: true, recordings: [SUMMARY] } },
  '/api/uploads/single': { body: { ok: true, resourceKey: 'recordings/direct.wav', name: 'recording.wav', size: 3, sha256: '' } },
  '/api/recording-engines/reng-07b3ea6a/test': { body: { ok: true, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true }, latencyMs: 120, detail: 'health ok', maxDurationS: 14400, capabilitySource: 'health' } },
  '/api/recording-engines': { body: { ok: true, engines: [ENGINE], defaultEngineId: 'reng-07b3ea6a', backupEngineId: null, voiceprintThreshold: 0.6, voiceprintMinSpeechS: 30 } },
  '/api/voiceprints': { body: { ok: true, voiceprints: [{ id: 'vp-d8a1913b', name: '张三', embeddingModel: 'campplus-54158b13', dims: 192, speechS: 744, sourceRecordingTitle: '组会 · 项目进展', registeredAtMs: 1797295770671 }], threshold: 0.6, minSpeechS: 30 } },
  '/api/projects': { body: { ok: true, projects: [{ name: 'stand', description: '主工程' }, { name: 'kai', description: '' }] } },
};

const TECH_RE = /campplus|阈值|dims|192|embedding/i;

function wireCalls(page) {
  const calls = [];
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.pathname.startsWith('/api/recordings/import')) calls.push({ path: u.pathname, body: req.postData() || '' });
  });
  return calls;
}

async function installFakeMic(page) {
  await page.evaluate(() => {
    const tracks = [{ stop() {} }];
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => tracks });
    class FakeMR {
      static isTypeSupported() { return true; }
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; this.ondataavailable = null; this.onstop = null; this.onerror = null; }
      start() { this.state = 'recording'; setTimeout(() => { if (this.ondataavailable) this.ondataavailable({ data: new Blob(['abc'], { type: 'audio/webm' }) }); }, 20); }
      stop() { this.state = 'inactive'; setTimeout(() => { if (this.onstop) this.onstop(); }, 20); }
    }
    window.MediaRecorder = FakeMR;
    const RealAC = window.AudioContext || window.webkitAudioContext;
    if (RealAC) window.AudioContext = class extends RealAC { decodeAudioData() { return Promise.reject(new Error('fake decode')); } };
  });
}

async function pickStandOption(page, triggerSel, label) {
  await page.locator(triggerSel).click();
  await settle(page, 150);
  const opts = page.locator('.stand-select-item');
  const n = await opts.count();
  for (let i = 0; i < n; i += 1) {
    if ((await opts.nth(i).innerText()).trim() === label) { await opts.nth(i).click(); break; }
  }
  await settle(page, 150);
}

async function desktopPass(browser, colorScheme, tag) {
  const s = await createSession(browser, { width: 1440, height: 900, colorScheme, apiStubs: API });
  const calls = wireCalls(s.page);
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  const btn = s.page.locator('#recording-btn');
  ok(`desktop/${tag} 活动栏录音入口可见`, await btn.count() === 1 && await btn.isVisible());
  await btn.click();
  await settle(s.page, 500);
  const side = await s.page.evaluate(() => {
    const p = document.getElementById('panel-recordings');
    const rec = document.getElementById('recording-record-btn');
    return {
      active: !!p?.classList.contains('active'),
      title: p?.querySelector('.panel-title')?.textContent?.trim() || '',
      engine: p?.querySelector('.recording-engine-name')?.textContent?.trim() || '',
      search: !!document.getElementById('recording-search-input'),
      importBtn: !!document.getElementById('recording-import-btn'),
      recordBtn: !!rec && !!rec.querySelector('svg'),
      projectRow: !!document.getElementById('recording-project-row') && !document.getElementById('recording-project-row').hidden,
    };
  });
  ok(`desktop/${tag} 侧栏壳（标题/引擎胶囊/搜索/导入/直录/项目行）`,
    side.active && side.title === '录音' && side.search && side.importBtn && side.recordBtn && side.projectRow,
    JSON.stringify(side));
  await pickStandOption(s.page, '#recording-project-host .stand-select-trigger', 'stand');
  const proj = await s.page.evaluate(() => localStorage.getItem('nebflow_recording_project_v1'));
  ok(`desktop/${tag} 项目选择器写入记忆`, proj === 'stand', String(proj));

  await installFakeMic(s.page);
  await s.page.locator('#recording-record-btn').click();
  await settle(s.page, 400);
  const cap = await s.page.evaluate(() => {
    const bar = document.querySelector('#recording-capture-host .recording-capture-bar');
    return { bar: !!bar, stop: !!bar?.querySelector('[data-rec-capture="stop"]'), cancel: !!bar?.querySelector('[data-rec-capture="cancel"]'), pressed: document.getElementById('recording-record-btn')?.getAttribute('aria-pressed') };
  });
  ok(`desktop/${tag} 直录中状态条 + 按钮态`, cap.bar && cap.stop && cap.cancel && cap.pressed === 'true', JSON.stringify(cap));
  await s.page.locator('[data-rec-capture="stop"]').click();
  await settle(s.page, 900);
  const importBody = calls.length ? JSON.parse(calls[calls.length - 1].body || '{}') : {};
  ok(`desktop/${tag} 直录停止后上传并导入（带 projectId）`,
    calls.length >= 1 && importBody.projectId === 'stand' && String(importBody.path || '').length > 0,
    JSON.stringify(importBody));
  await shot(s.page, `recording-desktop-sidebar-${tag}`);

  {
    await s.page.locator('[data-recording-open="rec-8eff4aea"]').click();
    await settle(s.page, 800);
    const doc = await s.page.evaluate(() => {
      const pane = document.getElementById('recording-doc');
      return {
        chips: [...(pane?.querySelectorAll('.recording-doc-chip') || [])].map((c) => c.textContent.trim()),
        segs: [...(pane?.querySelectorAll('.recording-doc-seg') || [])].map((x) => x.getAttribute('data-rec-seg-start')),
        tools: [...(pane?.querySelectorAll('.recording-doc-tool') || [])].map((b) => b.getAttribute('data-recording-act')),
      };
    });
    ok('desktop 文稿页已合并块保留逐句起点（点句可跳）',
      JSON.stringify(doc.segs) === JSON.stringify(['0', '3', '13']) && doc.chips.length === 2,
      JSON.stringify(doc));
    ok('desktop 文稿页工具（声纹/术语表/导出）', ['voiceprints', 'terms', 'export'].every((x) => doc.tools.includes(x)), JSON.stringify(doc.tools));
    await s.page.locator('.recording-doc-seg').nth(1).click();
    await settle(s.page, 150);
    await s.page.locator('.recording-doc-chip').first().click();
    await settle(s.page, 250);
    const card = await s.page.evaluate(() => {
      const c = document.querySelector('.recording-speaker-card');
      const text = c?.innerText?.replace(/\s+/g, ' ').trim() || '';
      return { present: !!c, text, toggle: !!c?.querySelector('[data-recording-act="vp-toggle"]') };
    });
    ok('desktop 说话人卡只出人话读数（登记声纹 + 说过时长）',
      card.present && card.toggle && !TECH_RE.test(card.text) && card.text.includes('00:36'), card.text);
    await shot(s.page, `recording-desktop-speaker-card-${tag}`);
    await s.page.locator('.recording-speaker-actions [data-recording-act="sheet-cancel"]').click();
    await s.page.locator('.recording-doc-tool[data-recording-act="voiceprints"]').click();
    await settle(s.page, 500);
    const vp = await s.page.evaluate(() => {
      const d = document.querySelector('.recording-vp-dialog');
      const text = d?.innerText?.replace(/\s+/g, ' ').trim() || '';
      return { present: !!d, text, threshold: !!document.getElementById('recording-vp-threshold-input') };
    });
    ok('desktop 声纹窗隐藏技术参数（无阈值输入/模型名/维度）且保留人话读数',
      vp.present && !vp.threshold && !TECH_RE.test(vp.text) && /语音/.test(vp.text), vp.text.slice(0, 160));
    await shot(s.page, `recording-desktop-voiceprints-${tag}`);
  }
  ok(`desktop/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

async function mobilePass(browser, colorScheme, tag) {
  const s = await createSession(browser, { width: 390, height: 844, isMobile: true, hasTouch: true, colorScheme, apiStubs: API });
  const calls = wireCalls(s.page);
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 800);
  ok(`mobile/${tag} mobile-layer`, await s.page.evaluate(() => document.body.classList.contains('mobile-layer')));
  await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
  await settle(s.page, 400);
  const hubRow = s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]');
  ok(`mobile/${tag} 工作台「录音」行`, await hubRow.count() === 1);
  await hubRow.click();
  await settle(s.page, 700);
  const list = await s.page.evaluate(() => {
    const p = document.querySelector('.mobile-page[data-page="recordings"]');
    const row = p?.querySelector('.rm-project-row');
    return {
      live: !!p?.classList.contains('live'),
      record: !!p?.querySelector('[data-rm-act="record"]'),
      importBtn: !!p?.querySelector('[data-rm-act="import"]'),
      project: !!row && !row.hidden && !!p?.querySelector('.rm-project-host .stand-select-trigger'),
      rows: p?.querySelectorAll('.rm-row').length || 0,
    };
  });
  ok(`mobile/${tag} 列表页（直录/导入/项目选择器/行）`, list.live && list.record && list.importBtn && list.project && list.rows >= 1, JSON.stringify(list));
  await pickStandOption(s.page, '.mobile-page[data-page="recordings"] .rm-project-host .stand-select-trigger', 'stand');
  await installFakeMic(s.page);
  await s.page.locator('.mobile-page[data-page="recordings"] [data-rm-act="record"]').click();
  await settle(s.page, 400);
  ok(`mobile/${tag} 直录中状态条`, await s.page.locator('.rm-capture-host [data-rm-capture="stop"]').count() === 1);
  await s.page.locator('.rm-capture-host [data-rm-capture="stop"]').click();
  await settle(s.page, 900);
  const importBody = calls.length ? JSON.parse(calls[calls.length - 1].body || '{}') : {};
  ok(`mobile/${tag} 直录导入带 projectId`, importBody.projectId === 'stand', JSON.stringify(importBody));
  await shot(s.page, `recording-mobile-list-${tag}`);
  await s.page.locator('.mobile-page[data-page="recordings"] [data-rm-open="rec-8eff4aea"]').click();
  await settle(s.page, 700);
  const detail = await s.page.evaluate(() => {
    const p = document.querySelector('.mobile-page[data-page="recording-detail"]');
    return {
      live: !!p?.classList.contains('live'),
      segs: [...(p?.querySelectorAll('.rm-seg') || [])].map((x) => x.getAttribute('data-rm-seg-start')),
      chips: p?.querySelectorAll('.rm-chip').length || 0,
    };
  });
  ok(`mobile/${tag} 详情页逐句起点 + 说话人胶囊`,
    detail.live && JSON.stringify(detail.segs) === JSON.stringify(['0', '3', '13']) && detail.chips === 2,
    JSON.stringify(detail));
  const chip = s.page.locator('.mobile-page[data-page="recording-detail"] .rm-chip').first();
  if (await chip.count()) {
    await chip.click();
    await settle(s.page, 350);
    const sheet = await s.page.evaluate(() => {
      const sh = document.querySelector('.rm-sheet-wrap.is-open .rm-sheet');
      const text = sh?.innerText?.replace(/\s+/g, ' ').trim() || '';
      return { present: !!sh, text, toggle: !!sh?.querySelector('[data-rm-act="vp-toggle"]') };
    });
    ok(`mobile/${tag} 说话人底卡只出人话读数（无技术参数）`,
      sheet.present && sheet.toggle && !TECH_RE.test(sheet.text) && sheet.text.includes('00:36'), sheet.text);
    await shot(s.page, `recording-mobile-detail-${tag}`);
  }
  ok(`mobile/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod);
try {
  await desktopPass(browser, 'dark', 'dark');
  await desktopPass(browser, 'light', 'light');
  await mobilePass(browser, 'dark', 'dark');
  await mobilePass(browser, 'light', 'light');
  console.log(`\nrecording-panel-ui: ${checks} PASS`);
} finally {
  await browser.close();
}
