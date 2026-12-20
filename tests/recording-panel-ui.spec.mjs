// recording-panel-ui.spec.mjs — 录音面板前端真渲染覆盖（静态树桩，零端口，不连 6138）。
//
// 覆盖：电脑端入口/侧栏（引擎胶囊/搜索/直录/导入/项目选择器）；直录五态
// （空闲 / 录音中 / 暂停 / 中断找回 / 权限被拒，light+dark 截图）
// + 丢弃草稿 + 到点自动停；文稿页点句跳播起点、说话人卡与声纹窗不露技术参数
// （阈值输入/模型名/维度）；手机端工作台录音行/列表/详情/直录/项目选择器/说话人底卡
// （手机端旧链路本批不动）。可选 RECORDING_UI_SHOTS=<dir> 落亮/暗截图。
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
const CAPTURE_ID = 'cap-00000001';
const DRAFT_ID = 'cap-deadbeef';
/** 草稿元数据桩（捕获接口最长期前缀命中；GET 列表与 POST 创建共用一份 body）。 */
const CAPTURE_STUB = {
  body: {
    ok: true,
    captureId: CAPTURE_ID,
    createdAtMs: 1797295762521,
    captures: [],
  },
};
const API = {
  '/api/recordings/rec-8eff4aea': { body: { ok: true, recording: DETAIL } },
  '/api/recordings/import': { body: { ok: true, recording: SUMMARY } },
  '/api/recordings/captures/cap-00000001/chunks': {
    body: { ok: true, seq: 0, bytes: 160000, durationMs: 5000, totalBytes: 160000, totalDurationMs: 5000, duplicate: false },
  },
  '/api/recordings/captures/cap-00000001/finalize': {
    body: { ok: true, recordingId: 'rec-8eff4aea', recording: SUMMARY },
  },
  '/api/recordings/captures': CAPTURE_STUB,
  '/api/recordings': { body: { ok: true, recordings: [SUMMARY] } },
  '/api/uploads/single': { body: { ok: true, resourceKey: 'recordings/direct.wav', name: 'recording.wav', size: 3, sha256: '' } },
  '/api/recording-engines/reng-07b3ea6a/test': { body: { ok: true, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true }, latencyMs: 120, detail: 'health ok', maxDurationS: 14400, capabilitySource: 'health' } },
  '/api/recording-engines': { body: { ok: true, engines: [ENGINE], defaultEngineId: 'reng-07b3ea6a', backupEngineId: null, voiceprintThreshold: 0.6, voiceprintMinSpeechS: 30 } },
  '/api/voiceprints': { body: { ok: true, voiceprints: [{ id: 'vp-d8a1913b', name: '张三', embeddingModel: 'campplus-54158b13', dims: 192, speechS: 744, sourceRecordingTitle: '组会 · 项目进展', registeredAtMs: 1797295770671 }], threshold: 0.6, minSpeechS: 30 } },
  '/api/projects': { body: { ok: true, projects: [{ name: 'stand', description: '主工程' }, { name: 'kai', description: '' }] } },
  '/api/stt/status': { body: { ok: true, configured: false } },
  '/api/plugins': { body: { ok: true, plugins: [] } },
};

const TECH_RE = /campplus|阈值|dims|192|embedding/i;

function wireCalls(page) {
  const calls = [];
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.pathname.startsWith('/api/recordings/captures') || u.pathname.startsWith('/api/recordings/import')) {
      calls.push({ method: req.method(), path: u.pathname, body: req.postData() || '' });
    }
  });
  return calls;
}

/** 手机端旧链路（MediaRecorder）的假麦克风；手机端本批不动，保留原桩。 */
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

/**
 * 电脑端批 2 采集核心（PCM 分块）的假音频环境：AudioContext + AudioWorkletNode
 * 以固定节奏喂 16k 合成正弦帧（0.1s/帧，每 5ms 一帧 ⇒ 约 250ms 出一块 5s 块）。
 */
async function installFakeMicPcm(page, opts = {}) {
  await page.evaluate((o) => {
    if (o.deny) {
      navigator.mediaDevices.getUserMedia = async () => {
        const e = new Error('permission denied');
        e.name = 'NotAllowedError';
        throw e;
      };
    } else {
      const tracks = [{ stop() {} }];
      navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => tracks });
    }
    const sourceProto = { connect() {}, disconnect() {} };
    class FakeAC {
      constructor() {
        this.sampleRate = 16000;
        this.destination = {};
        this.audioWorklet = { addModule: async () => {} };
      }
      createMediaStreamSource() { return Object.create(sourceProto); }
      async close() {}
    }
    window.AudioContext = FakeAC;
    window.webkitAudioContext = FakeAC;
    window.AudioWorkletNode = class {
      constructor() {
        this.port = { postMessage() {}, onmessage: null };
        this._timer = setInterval(() => {
          if (!this.port.onmessage) return;
          const frame = new Float32Array(1600); // 0.1s @ 16k
          for (let i = 0; i < frame.length; i += 1) {
            frame[i] = 0.5 * Math.sin((2 * Math.PI * i) / 100);
          }
          this.port.onmessage({ data: frame });
        }, 5);
      }
      connect() {}
      disconnect() { clearInterval(this._timer); }
    };
  }, opts);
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

async function openRecordingsPanel(s, tag) {
  const btn = s.page.locator('#recording-btn');
  ok(`${tag} 活动栏录音入口可见`, await btn.count() === 1 && await btn.isVisible());
  await btn.click();
  await settle(s.page, 500);
}

async function desktopPass(browser, colorScheme, tag) {
  API['/api/recordings/captures'].body.captures = [];
  const s = await createSession(browser, { width: 1440, height: 900, colorScheme, apiStubs: API });
  const calls = wireCalls(s.page);
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  await openRecordingsPanel(s, `desktop/${tag}`);
  const side = await s.page.evaluate(() => {
    const p = document.getElementById('panel-recordings');
    const rec = document.getElementById('recording-record-btn');
    const head = p?.querySelector('.recording-panel-head-actions');
    const btns = head ? [...head.querySelectorAll('button')] : [];
    const headCs = head ? getComputedStyle(head) : null;
    const recCs = rec ? getComputedStyle(rec) : null;
    const icon = rec?.querySelector('svg');
    const iconCs = icon ? getComputedStyle(icon) : null;
    return {
      active: !!p?.classList.contains('active'),
      title: p?.querySelector('.panel-title')?.textContent?.trim() || '',
      engine: p?.querySelector('.recording-engine-name')?.textContent?.trim() || '',
      search: !!document.getElementById('recording-search-input'),
      importBtn: !!document.getElementById('recording-import-btn'),
      recordBtn: !!rec && !!rec.querySelector('svg'),
      projectRow: !!document.getElementById('recording-project-row') && !document.getElementById('recording-project-row').hidden,
      pill: !!head && head.classList.contains('header-actions-pill'),
      pillHeight: headCs?.height || '',
      pillPad: headCs ? `${headCs.paddingLeft} ${headCs.paddingRight}` : '',
      pillGap: headCs?.gap || '',
      memberSizes: btns.map((b) => { const c = getComputedStyle(b); return `${parseFloat(c.width)}x${parseFloat(c.height)}`; }),
      memberIcon: iconCs ? `${parseFloat(iconCs.width)}x${parseFloat(iconCs.height)}` : '',
      memberBorder: recCs?.borderTopWidth || '',
      memberBg: recCs?.backgroundColor || '',
      noFab: btns.every((b) => !b.classList.contains('g2-fab') && !b.classList.contains('stand-fab') && !b.classList.contains('ui-fab') && !b.classList.contains('ds-btn-row__item--icon')),
      memberLabels: btns.map((b) => b.getAttribute('aria-label') || ''),
      togglePressed: rec?.getAttribute('aria-pressed') || '',
      toggleLabel: rec?.getAttribute('aria-label') || '',
      toggleIcon: rec?.dataset.iconState || '',
    };
  });
  ok(`desktop/${tag} 侧栏壳（标题/引擎胶囊/搜索/导入/直录/项目行）`,
    side.active && side.title === '录音' && side.search && side.importBtn && side.recordBtn && side.projectRow,
    JSON.stringify(side));
  ok(`desktop/${tag} 顶栏 = 单枚 32px 毛玻璃胶囊（主会话 #header-actions-pill 同档，成员 26×26/图标 16/透明零描边/禁挂单钮族）`,
    side.pill && side.pillHeight === '32px' && side.pillPad === '3px 3px' && side.pillGap === '2px'
    && JSON.stringify(side.memberSizes) === JSON.stringify(['26x26', '26x26'])
    && side.memberIcon === '16x16' && side.memberBorder === '0px'
    && side.memberBg === 'rgba(0, 0, 0, 0)' && side.noFab
    && side.memberLabels.length === 2 && side.memberLabels[0] === '开始录音',
    JSON.stringify(side));
  ok(`desktop/${tag} toggle idle 态（mic / aria-pressed=false / 开始录音）`,
    side.togglePressed === 'false' && side.toggleLabel === '开始录音' && side.toggleIcon === 'mic',
    JSON.stringify({ pressed: side.togglePressed, label: side.toggleLabel, icon: side.toggleIcon }));
  ok(`desktop/${tag} 空闲态无捕获条/找回卡`,
    await s.page.locator('#recording-capture-host .recording-capture-bar').count() === 0);
  await pickStandOption(s.page, '#recording-project-host .stand-select-trigger', 'stand');
  const proj = await s.page.evaluate(() => localStorage.getItem('nebflow_recording_project_v1'));
  ok(`desktop/${tag} 项目选择器写入记忆`, proj === 'stand', String(proj));

  // ── 录音中 → 暂停 → 继续 → 停止（分块落盘 → finalize）────────────────────
  await installFakeMicPcm(s.page);
  await s.page.locator('#recording-record-btn').click();
  await settle(s.page, 500);
  const live = await s.page.evaluate(() => {
    const bar = document.querySelector('#recording-capture-host .recording-capture-bar');
    const meter = bar?.querySelector('[data-rec-volume]');
    const row = bar?.querySelector('.recording-capture-actions');
    const btns = row ? [...row.querySelectorAll('button')] : [];
    const stop = row?.querySelector('[data-rec-capture="stop"]');
    const cancel = row?.querySelector('[data-rec-capture="cancel"]');
    const stopCs = stop ? getComputedStyle(stop) : null;
    const cancelCs = cancel ? getComputedStyle(cancel) : null;
    const icon = stop?.querySelector('svg');
    const iconCs = icon ? getComputedStyle(icon) : null;
    const toggle = document.getElementById('recording-record-btn');
    return {
      live: !!bar?.classList.contains('is-live'),
      paused: !!bar?.classList.contains('is-paused'),
      title: bar?.querySelector('.recording-capture-title')?.textContent?.trim() || '',
      time: bar?.querySelector('[data-rec-capture-time]')?.textContent?.trim() || '',
      actionOrder: btns.map((b) => b.getAttribute('data-rec-capture')),
      stop: !!stop,
      cancel: !!cancel,
      pauseOrResume: !!bar?.querySelector('[data-rec-capture="pause"], [data-rec-capture="resume"]'),
      textBtns: btns.map((b) => b.textContent.trim()),
      stopPrimary: !!stop?.classList.contains('ds-btn-row__item--icon') && !!stop?.classList.contains('ds-btn-row__item--primary'),
      stopSize: stopCs ? `${parseFloat(stopCs.width)}x${parseFloat(stopCs.height)}` : '',
      stopBg: stopCs?.backgroundColor || '',
      stopColor: stopCs?.color || '',
      stopIconSize: iconCs ? `${parseFloat(iconCs.width)}x${parseFloat(iconCs.height)}` : '',
      stopIconFill: iconCs?.fill || '',
      stopLabel: stop?.getAttribute('aria-label') || '',
      cancelH: cancelCs?.height || '',
      cancelBg: cancelCs?.backgroundColor || '',
      cancelLabel: cancel?.textContent?.trim() || '',
      meter: !!meter && meter.getAttribute('aria-valuemax') === '100' && Number(meter.getAttribute('aria-valuenow')) > 0,
      note: bar?.querySelector('[data-rec-save-note]')?.textContent?.trim() || '',
      pressed: toggle?.getAttribute('aria-pressed'),
      toggleLabel: toggle?.getAttribute('aria-label') || '',
      toggleIcon: toggle?.dataset.iconState || '',
    };
  });
  ok(`desktop/${tag} 录音中态（两行 bar / 样本计时 / 音量条 / toggle pause / 停止+取消两枚）`,
    live.live && !live.paused && live.title === '正在录音' && /^\d{2}:\d{2}$/.test(live.time)
    && !live.pauseOrResume && live.stop && live.cancel && live.meter && live.note.length > 0
    && live.pressed === 'true' && live.toggleLabel === '暂停' && live.toggleIcon === 'pause',
    JSON.stringify(live));
  ok(`desktop/${tag} 录制条动作行几何（停止=40×40 墨色实底圆钮+实心方块18px / 取消=32 高文字钮最右 / 无 pause-resume 文字钮）`,
    JSON.stringify(live.actionOrder) === JSON.stringify(['stop', 'cancel'])
    && live.stopPrimary && live.stopSize === '40x40'
    && live.stopIconSize === '18x18' && live.stopIconFill === live.stopColor
    && live.stopLabel === '停止录音' && live.textBtns[0] === ''
    && live.cancelH === '32px' && live.cancelBg === 'rgba(0, 0, 0, 0)'
    && live.cancelLabel === '取消录音' && live.stopBg !== live.cancelBg,
    JSON.stringify(live));

  // 暂停：点顶栏 toggle（唯一三态主钮）；标题改「已暂停」、计时冻结、音量归零、期间不再出块；
  // 录制条动作行仍只有停止+取消且位置不变。
  await s.page.locator('#recording-record-btn').click();
  await settle(s.page, 150);
  const paused1 = await s.page.evaluate(() => {
    const bar = document.querySelector('#recording-capture-host .recording-capture-bar');
    const row = bar?.querySelector('.recording-capture-actions');
    const toggle = document.getElementById('recording-record-btn');
    return {
      paused: !!bar?.classList.contains('is-paused'),
      title: bar?.querySelector('.recording-capture-title')?.textContent?.trim() || '',
      time: bar?.querySelector('[data-rec-capture-time]')?.textContent?.trim() || '',
      resume: !!bar?.querySelector('[data-rec-capture="resume"]'),
      pause: !!bar?.querySelector('[data-rec-capture="pause"]'),
      actionOrder: row ? [...row.querySelectorAll('button')].map((b) => b.getAttribute('data-rec-capture')) : [],
      togglePressed: toggle?.getAttribute('aria-pressed') || '',
      toggleLabel: toggle?.getAttribute('aria-label') || '',
      toggleIcon: toggle?.dataset.iconState || '',
      level: Number(bar?.querySelector('[data-rec-volume]')?.getAttribute('aria-valuenow') || -1),
    };
  });
  const chunkCallsAtPause = calls.filter((c) => c.method === 'PUT' && c.path.includes('/chunks/')).length;
  await settle(s.page, 600);
  const paused2 = await s.page.evaluate(() => {
    const bar = document.querySelector('#recording-capture-host .recording-capture-bar');
    return {
      time: bar?.querySelector('[data-rec-capture-time]')?.textContent?.trim() || '',
    };
  });
  const chunkCallsAfterPause = calls.filter((c) => c.method === 'PUT' && c.path.includes('/chunks/')).length;
  ok(`desktop/${tag} 暂停态（已暂停 / toggle 变 play+继续 / aria-pressed=true / 计时冻结 / 音量 0 / 停止+取消不位移 / 暂停期间不出块）`,
    paused1.paused && paused1.title === '已暂停' && /^\d{2}:\d{2}$/.test(paused1.time)
    && !paused1.resume && !paused1.pause
    && JSON.stringify(paused1.actionOrder) === JSON.stringify(['stop', 'cancel'])
    && paused1.togglePressed === 'true' && paused1.toggleLabel === '继续' && paused1.toggleIcon === 'play'
    && paused1.level === 0 && paused1.time === paused2.time && chunkCallsAfterPause === chunkCallsAtPause,
    JSON.stringify({ paused1, paused2, chunkCallsAtPause, chunkCallsAfterPause }));
  await shot(s.page, `recording-desktop-live-${tag}`);
  await shot(s.page, `recording-desktop-paused-${tag}`);

  // 继续 → 点顶栏 toggle 恢复计时与出块；停止 → 等队列清空 → finalize（带 projectId）。
  await s.page.locator('#recording-record-btn').click();
  // 计时时钟 1s 一拍（性能红线：轮询 ≥1000ms），等下一拍再读显示。
  await settle(s.page, 1200);
  const resumed = await s.page.evaluate(() => {
    const bar = document.querySelector('#recording-capture-host .recording-capture-bar');
    const toggle = document.getElementById('recording-record-btn');
    return {
      live: !!bar?.classList.contains('is-live'),
      paused: !!bar?.classList.contains('is-paused'),
      time: bar?.querySelector('[data-rec-capture-time]')?.textContent?.trim() || '',
      togglePressed: toggle?.getAttribute('aria-pressed') || '',
      toggleLabel: toggle?.getAttribute('aria-label') || '',
      toggleIcon: toggle?.dataset.iconState || '',
    };
  });
  ok(`desktop/${tag} 继续后回到录音中（toggle 回 pause / 计时继续走，块续发）`,
    resumed.live && !resumed.paused && resumed.time !== paused1.time
    && resumed.togglePressed === 'true' && resumed.toggleLabel === '暂停' && resumed.toggleIcon === 'pause',
    JSON.stringify(resumed));
  await s.page.locator('[data-rec-capture="stop"]').click();
  await settle(s.page, 1200);
  const finalizeCalls = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/finalize'));
  const fin = finalizeCalls.length ? JSON.parse(finalizeCalls[finalizeCalls.length - 1].body || '{}') : {};
  const chunkPuts = calls.filter((c) => c.method === 'PUT' && c.path.includes('/chunks/')).length;
  ok(`desktop/${tag} 停止后分块已落盘并 finalize（带 projectId）`,
    chunkPuts >= 1 && finalizeCalls.length === 1 && finalizeCalls[0].path === `/api/recordings/captures/${CAPTURE_ID}/finalize`
    && fin.projectId === 'stand', JSON.stringify({ chunkPuts, finalizeCalls, fin }));
  const afterStop = await s.page.evaluate(() => ({
    bar: document.querySelectorAll('#recording-capture-host .recording-capture-bar').length,
    pressed: document.getElementById('recording-record-btn')?.getAttribute('aria-pressed'),
    icon: document.getElementById('recording-record-btn')?.dataset.iconState,
    label: document.getElementById('recording-record-btn')?.getAttribute('aria-label'),
  }));
  ok(`desktop/${tag} 停止后捕获条收起、toggle 复原 idle（mic / false / 开始录音）`,
    afterStop.bar === 0 && afterStop.pressed === 'false' && afterStop.icon === 'mic' && afterStop.label === '开始录音',
    JSON.stringify(afterStop));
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

/** 中断找回 + 丢弃 + 权限被拒 + 空闲四态（light/dark 截图对照 preview）。 */
async function desktopStatesPass(browser, colorScheme, tag) {
  // ① 空闲基线（无草稿）
  API['/api/recordings/captures'].body.captures = [];
  const sIdle = await createSession(browser, { width: 1440, height: 900, colorScheme, apiStubs: API });
  await sIdle.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(sIdle.page, 700);
  await openRecordingsPanel(sIdle, `state-idle/${tag}`);
  ok(`state-idle/${tag} 空闲态无捕获条`, await sIdle.page.locator('#recording-capture-host .recording-capture-bar').count() === 0);
  await shot(sIdle.page, `recording-state-idle-${tag}`);
  await sIdle.close();

  // ② 中断找回卡：草稿 01:12 / 1.1 MB / 最后保存时间；点「转写这段」→ finalize。
  const recoverStub = {
    body: {
      ok: true,
      captureId: CAPTURE_ID,
      createdAtMs: 1797295762521,
      captures: [{
        captureId: DRAFT_ID,
        createdAtMs: 1797295762521,
        lastChunkAtMs: 1797295770000,
        durationMs: 72000,
        bytes: 1152000,
        chunkCount: 18,
        sampleRate: 16000,
      }],
    },
  };
  const recoverApi = {
    ...API,
    '/api/recordings/captures': recoverStub,
    [`/api/recordings/captures/${DRAFT_ID}/finalize`]: {
      body: { ok: true, recordingId: 'rec-8eff4aea', recording: SUMMARY },
    },
  };
  const sRec = await createSession(browser, { width: 1440, height: 900, colorScheme, apiStubs: recoverApi });
  const recCalls = wireCalls(sRec.page);
  await sRec.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(sRec.page, 700);
  await openRecordingsPanel(sRec, `state-recover/${tag}`);
  await settle(sRec.page, 300);
  const rec = await sRec.page.evaluate((id) => {
    const card = document.querySelector(`#recording-capture-host [data-rec-recover="${id}"]`);
    return {
      present: !!card,
      recover: !!card?.classList.contains('is-recover'),
      title: card?.querySelector('.recording-capture-title')?.textContent?.trim() || '',
      time: card?.querySelector('.recording-capture-time')?.textContent?.trim() || '',
      meta: card?.querySelector('[data-rec-recover-meta]')?.textContent?.trim() || '',
      finalizeBtn: card?.querySelector('[data-rec-recover-act="finalize"]')?.textContent?.trim() || '',
      discardBtn: card?.querySelector('[data-rec-recover-act="discard"]')?.textContent?.trim() || '',
    };
  }, DRAFT_ID);
  ok(`state-recover/${tag} 找回卡（标题/时长/已保存体积与时间/转写这段/丢弃）`,
    rec.present && rec.recover && rec.title === '发现未完成的录音' && rec.time === '01:12'
    && rec.meta.includes('已保存') && rec.meta.includes('MB') && /\d{2}-\d{2} \d{2}:\d{2}/.test(rec.meta)
    && rec.finalizeBtn === '转写这段' && rec.discardBtn === '丢弃',
    JSON.stringify(rec));
  await shot(sRec.page, `recording-state-recover-${tag}`);
  recoverStub.body.captures = [];
  await sRec.page.locator(`[data-rec-recover="${DRAFT_ID}"] [data-rec-recover-act="finalize"]`).click();
  await settle(sRec.page, 700);
  const recFin = recCalls.filter((c) => c.method === 'POST' && c.path === `/api/recordings/captures/${DRAFT_ID}/finalize`);
  ok(`state-recover/${tag} 点「转写这段」调用 finalize 且卡片消失`,
    recFin.length === 1
    && await sRec.page.locator(`#recording-capture-host [data-rec-recover="${DRAFT_ID}"]`).count() === 0,
    JSON.stringify(recCalls));
  ok(`state-recover/${tag} 零页面异常`, sRec.errors.length === 0, JSON.stringify(sRec.errors));
  await sRec.close();

  // ③ 丢弃草稿：DELETE 后卡片消失、不触发 finalize/import。
  const discardStub = {
    body: {
      ok: true,
      captures: [{
        captureId: DRAFT_ID, createdAtMs: 1797295762521, lastChunkAtMs: 1797295770000,
        durationMs: 30000, bytes: 480000, chunkCount: 8, sampleRate: 16000,
      }],
    },
  };
  const sDis = await createSession(browser, {
    width: 1440, height: 900, colorScheme,
    apiStubs: { ...API, '/api/recordings/captures': discardStub },
  });
  const disCalls = wireCalls(sDis.page);
  await sDis.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(sDis.page, 700);
  await openRecordingsPanel(sDis, `state-discard/${tag}`);
  await settle(sDis.page, 300);
  discardStub.body.captures = [];
  await sDis.page.locator(`[data-rec-recover="${DRAFT_ID}"] [data-rec-recover-act="discard"]`).click();
  await settle(sDis.page, 600);
  const delCalls = disCalls.filter((c) => c.method === 'DELETE' && c.path === `/api/recordings/captures/${DRAFT_ID}`);
  ok(`state-discard/${tag} 点「丢弃」调用 DELETE 且卡片消失、不产生转写`,
    delCalls.length === 1
    && disCalls.filter((c) => c.path.endsWith('/finalize') || c.path.includes('/import')).length === 0
    && await sDis.page.locator(`#recording-capture-host [data-rec-recover="${DRAFT_ID}"]`).count() === 0,
    JSON.stringify(disCalls));
  await sDis.close();

  // ④ 权限被拒：显示既有 micDenied 文案；不创建草稿、不产生录音。
  API['/api/recordings/captures'].body.captures = [];
  const sDeny = await createSession(browser, { width: 1440, height: 900, colorScheme, apiStubs: API });
  const denyCalls = wireCalls(sDeny.page);
  await sDeny.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(sDeny.page, 700);
  await openRecordingsPanel(sDeny, `state-denied/${tag}`);
  await installFakeMicPcm(sDeny.page, { deny: true });
  await sDeny.page.locator('#recording-record-btn').click();
  await settle(sDeny.page, 400);
  const denied = await sDeny.page.evaluate(() => {
    const bar = document.querySelector('#recording-capture-host .recording-capture-bar');
    return {
      error: !!bar?.classList.contains('is-error'),
      text: bar?.textContent?.trim() || '',
      alert: bar?.querySelector('[role="alert"]')?.textContent?.trim() || '',
    };
  });
  const createdOnDeny = denyCalls.filter((c) => c.method === 'POST' && c.path === '/api/recordings/captures');
  ok(`state-denied/${tag} 权限被拒提示 micDenied，不创建草稿`,
    denied.error && denied.text.includes('麦克风权限被拒绝') && createdOnDeny.length === 0,
    JSON.stringify({ denied, denyCalls }));
  await shot(sDeny.page, `recording-state-denied-${tag}`);
  await sDeny.close();
}

/** 到点自动停：引擎上限 3s，样本计时到点后自动 finalize（不继续无限录）。 */
async function autoStopPass(browser, tag) {
  const limitApi = {
    ...API,
    '/api/recordings/captures': { body: { ok: true, captureId: CAPTURE_ID, createdAtMs: 1, captures: [] } },
    '/api/recording-engines/reng-07b3ea6a/test': {
      body: { ok: true, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true }, latencyMs: 10, detail: 'health ok', maxDurationS: 3, capabilitySource: 'health' },
    },
  };
  const s = await createSession(browser, { width: 1440, height: 900, colorScheme: 'dark', apiStubs: limitApi });
  const calls = wireCalls(s.page);
  // 面板在 boot 时即挂载并探测引擎连通（60s 节流）；先挂等待再 boot。
  const probe = s.page.waitForResponse((r) => r.url().includes('/api/recording-engines/reng-07b3ea6a/test'), { timeout: 8000 });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await probe;
  await settle(s.page, 200);
  await openRecordingsPanel(s, `autostop/${tag}`);
  await settle(s.page, 150);
  await installFakeMicPcm(s.page);
  await s.page.locator('#recording-record-btn').click();
  await settle(s.page, 1600);
  const fins = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/finalize'));
  const barCount = await s.page.locator('#recording-capture-host .recording-capture-bar.is-live').count();
  ok(`autostop/${tag} 到时长上限自动停止并 finalize`, fins.length === 1 && barCount === 0,
    JSON.stringify({ fins, barCount }));
  await s.close();
}

async function settingsCopyPass(browser, colorScheme, tag) {
  const s = await createSession(browser, { width: 1440, height: 900, colorScheme, apiStubs: API });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 600);
  await s.page.evaluate(async () => { (await import('/js/sidebar.js')).openSettingsPanel?.(); });
  await settle(s.page, 700);
  const toggle = s.page.locator('#recording-advance-toggle');
  await toggle.scrollIntoViewIfNeeded();
  if (await toggle.getAttribute('aria-expanded') !== 'true') {
    await toggle.click();
    await settle(s.page, 300);
  }
  await s.page.locator('#recording-add-row').click();
  await settle(s.page, 400);
  const moss = await s.page.evaluate(() => {
    const box = document.getElementById('recording-moss-help');
    const btn = document.getElementById('recording-moss-copy');
    const hint = box?.querySelector('.set-row-hint');
    return {
      present: !!box,
      hidden: !!box?.hidden,
      btnText: btn?.textContent?.trim() || '',
      hintText: hint?.textContent?.trim() || '',
      btnClass: btn?.className || '',
    };
  });
  ok(`settings/${tag} MOSS 部署提示词块紧邻协议说明且默认可见`,
    moss.present && !moss.hidden && moss.btnText.includes('复制本地 MOSS 部署提示词')
      && moss.hintText.includes('MOSS') && /\bset-btn\b/.test(moss.btnClass),
    JSON.stringify(moss));
  // 切到火山协议应隐藏（MOSS 只在 OpenAI 兼容协议下出现）
  await s.page.locator('#recording-proto .ui-seg-tab[data-value="volcano"]').click();
  await settle(s.page, 150);
  ok(`settings/${tag} 切到火山协议隐藏提示词块`,
    await s.page.evaluate(() => document.getElementById('recording-moss-help')?.hidden === true));
  await s.page.locator('#recording-proto .ui-seg-tab[data-value="openai"]').click();
  await settle(s.page, 150);
  ok(`settings/${tag} 切回 OpenAI 兼容协议显示提示词块`,
    await s.page.evaluate(() => document.getElementById('recording-moss-help')?.hidden === false));

  await s.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await s.page.evaluate(() => {
    window.__mossToasts = [];
    const orig = window.__showToast;
    window.__showToast = (...args) => {
      window.__mossToasts.push(args);
      return typeof orig === 'function' ? orig.apply(window, args) : undefined;
    };
  });
  await s.page.locator('#recording-moss-copy').click();
  await settle(s.page, 250);
  const clip = await s.page.evaluate(async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { text = ''; }
    return { text, toasts: window.__mossToasts || [] };
  });
  ok(`settings/${tag} 点复制后剪贴板含部署提示词关键配置项`,
    clip.text.length > 400
      && clip.text.includes('http://127.0.0.1:8000/v1/audio/transcriptions')
      && clip.text.includes('verbose_json')
      && clip.text.includes('MOSS-Transcribe-Diarize')
      && clip.text.includes('/health')
      && clip.text.includes('speaker_profiles'),
    `len=${clip.text.length}`);
  ok(`settings/${tag} 复制成功 toast 反馈`,
    Array.isArray(clip.toasts) && clip.toasts.some((t) => t[0] === '已复制部署提示词' && t[1] === 'success'),
    JSON.stringify(clip.toasts));
  await s.page.evaluate(() => document.getElementById('recording-section')?.scrollIntoView({ block: 'start' }));
  await settle(s.page, 200);
  await shot(s.page, `recording-settings-moss-${tag}`);
  ok(`settings/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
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
  const importCalls = calls.filter((c) => c.method === 'POST' && c.path === '/api/recordings/import');
  const importBody = importCalls.length ? JSON.parse(importCalls[importCalls.length - 1].body || '{}') : {};
  ok(`mobile/${tag} 直录导入带 projectId（旧链路本批未改）`, importBody.projectId === 'stand', JSON.stringify(importBody));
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

const SUMMARY_MD = '# 会议纪要\n\n- **结论**：方案已确认，按原计划推进。';

function summaryApiFixture() {
  const detail = { ...DETAIL, segments: SEGMENTS, summaryMarkdown: null, summaryStatus: null, summaryAtMs: null, summaryModel: null };
  const summarizeStub = { body: { ok: true, recording: null } };
  const applySummary = () => {
    const next = {
      ...detail,
      summaryMarkdown: SUMMARY_MD,
      summaryStatus: 'ready',
      summaryAtMs: 1797295771000,
      summaryModel: 'stub-small',
    };
    Object.assign(detail, next);
    summarizeStub.status = 200;
    summarizeStub.body = { ok: true, recording: next };
    return next;
  };
  const api = {
    ...API,
    '/api/recordings/rec-8eff4aea': { body: { ok: true, recording: detail } },
    '/api/recordings/rec-8eff4aea/summarize': summarizeStub,
  };
  return { api, detail, summarizeStub, applySummary };
}

function summaryGeom(page) {
  return page.evaluate(() => {
    const p = document.querySelector('.mobile-page[data-page="recording-detail"]');
    const bar = p?.querySelector('.rm-summary-row');
    const btns = bar ? [...bar.querySelectorAll('button')] : [];
    const vw = window.innerWidth;
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
    };
    const rects = btns.map(rect);
    const overlaps = [];
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i];
        const b = rects[j];
        if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) overlaps.push([i, j]);
      }
    }
    const clips = btns.map((b) => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1);
    const cap = p?.closest('.mobile-page')?.querySelector('.mobile-panel-capsule')
      || document.querySelector('.mobile-panel-capsule');
    const capR = cap ? rect(cap) : null;
    const fab = p?.closest('.mobile-page')?.querySelector('.rm-fab-primary');
    const fabR = fab && !fab.hidden ? rect(fab) : null;
    const hits = (r, x) => !!x && r.l < x.r - 0.5 && x.l < r.r - 0.5 && r.t < x.b - 0.5 && x.t < r.b - 0.5;
    return {
      vw,
      labels: btns.map((b) => b.textContent.trim()),
      rects,
      overlaps,
      clips,
      btnOut: rects.some((r) => r.l < 8 || r.r > vw - 8),
      overCapsule: capR ? rects.some((r) => hits(r, capR)) : false,
      overFab: fabR ? rects.some((r) => hits(r, fabR)) : false,
      capText: cap ? cap.textContent.trim() : '',
      capH: capR ? Math.round(capR.h) : 0,
      docScrollW: document.documentElement.scrollWidth,
      pageScrollW: p ? p.scrollWidth : 0,
    };
  });
}

function activeToggleStyle(page) {
  return page.evaluate(() => {
    const p = document.querySelector('.mobile-page[data-page="recording-detail"]');
    const active = p?.querySelector('.rm-summary-row button[aria-pressed="true"]');
    const inactive = p?.querySelector('.rm-summary-row button[aria-pressed="false"]');
    if (!active || !inactive) return null;
    const ca = getComputedStyle(active);
    const ci = getComputedStyle(inactive);
    return {
      activeText: active.textContent.trim(),
      activeClass: active.className,
      inactiveClass: inactive.className,
      activeBg: ca.backgroundColor,
      activeColor: ca.color,
      activeShadow: ca.boxShadow,
      inactiveBg: ci.backgroundColor,
      inactiveColor: ci.color,
      inactiveShadow: ci.boxShadow,
    };
  });
}

/** 手机端「整理」小版：390 与 320 宽都要过（次按钮不贴线/不穿字/不重叠/不挤标题胶囊）。 */
async function mobileSummaryPass(browser, width, tag) {
  const { api, detail, summarizeStub, applySummary } = summaryApiFixture();
  const s = await createSession(browser, {
    width, height: width <= 320 ? 700 : 844, isMobile: true, hasTouch: true, colorScheme: 'dark', apiStubs: api,
  });
  const calls = [];
  s.page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.pathname === '/api/recordings/rec-8eff4aea/summarize') calls.push({ method: req.method(), body: req.postData() || '' });
  });
  const openDetail = async () => {
    await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    await settle(s.page, 350);
    await s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]').click();
    await settle(s.page, 550);
    await s.page.locator('.mobile-page[data-page="recordings"] [data-rm-open="rec-8eff4aea"]').click();
    await settle(s.page, 650);
  };
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 800);
  await openDetail();

  const before = await summaryGeom(s.page);
  ok(`mobile-summary/${tag} 无成稿时只有「整理」次按钮且几何安全`,
    JSON.stringify(before.labels) === JSON.stringify(['整理']) && before.overlaps.length === 0
    && before.clips.every((c) => !c) && !before.btnOut && !before.overCapsule && !before.overFab
    && before.docScrollW <= width && before.pageScrollW <= width + 1
    && before.capText.includes('上线验证') && before.capH > 0,
    JSON.stringify(before));
  ok(`mobile-summary/${tag} 初始原文逐句可见（负控基线）`,
    await s.page.locator('.mobile-page[data-page="recording-detail"] .rm-seg').count() === 3);
  await shot(s.page, `recording-mobile-summary-before-${width}-${tag}`);

  applySummary();
  await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-act="summarize"]').click();
  await settle(s.page, 650);
  const after = await summaryGeom(s.page);
  const sumActive = await activeToggleStyle(s.page);
  const summary = await s.page.evaluate(() => {
    const body = document.querySelector('.mobile-page[data-page="recording-detail"] [data-rm-summary]');
    return {
      present: !!body,
      text: body?.innerText?.replace(/\s+/g, ' ').trim() || '',
      html: body?.innerHTML || '',
      segs: document.querySelectorAll('.mobile-page[data-page="recording-detail"] .rm-seg').length,
    };
  });
  ok(`mobile-summary/${tag} 点「整理」→ 调一次接口并切到整理稿（三段切换钮几何安全）`,
    calls.length === 1 && calls[0].method === 'POST'
    && JSON.stringify(after.labels) === JSON.stringify(['原文', '整理稿', '重新整理'])
    && after.overlaps.length === 0 && after.clips.every((c) => !c) && !after.btnOut
    && !after.overCapsule && !after.overFab
    && after.docScrollW <= width && after.pageScrollW <= width + 1
    && after.capText.includes('上线验证'),
    JSON.stringify({ calls, after }));
  ok(`mobile-summary/${tag} 成稿渲染出来且原文分段未被改写/未显示`,
    summary.present && summary.text.includes('方案已确认') && /<strong>/i.test(summary.html) && summary.segs === 0,
    JSON.stringify({ summary: { ...summary, html: summary.html.slice(0, 120) } }));
  ok(`mobile-summary/${tag} 成稿后原记录 segments 仍在（原文与成稿并存）`,
    Array.isArray(detail.segments) && detail.segments.length === 3 && String(detail.segments[0].text).includes('第一段第一句话'),
    JSON.stringify(detail.segments));
  await shot(s.page, `recording-mobile-summary-after-${width}-${tag}`);

  await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-view="original"]').click();
  await settle(s.page, 300);
  ok(`mobile-summary/${tag} 切回原文：逐句复习 + 视角按钮态正确`,
    await s.page.locator('.mobile-page[data-page="recording-detail"] .rm-seg').count() === 3
    && await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-view="original"]').getAttribute('aria-pressed') === 'true'
    && await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-summary]').count() === 0);
  const origActive = await activeToggleStyle(s.page);
  ok(`mobile-summary/${tag} 原文与整理稿选中态同源（同一胶囊填充，未选中同一弱化态）`,
    !!sumActive && !!origActive
    && sumActive.activeText === '整理稿' && origActive.activeText === '原文'
    && origActive.activeBg === sumActive.activeBg && origActive.activeColor === sumActive.activeColor
    && origActive.activeShadow === sumActive.activeShadow
    && origActive.activeClass === sumActive.activeClass && origActive.inactiveClass === sumActive.inactiveClass
    && origActive.activeBg !== origActive.inactiveBg && origActive.activeColor !== origActive.inactiveColor
    && origActive.inactiveBg === sumActive.inactiveBg && origActive.inactiveColor === sumActive.inactiveColor,
    JSON.stringify({ sumActive, origActive }));
  await shot(s.page, `recording-mobile-summary-original-${width}-${tag}`);

  // 失败负控：模型失败 → 明确错误提示，原转写仍在，成稿不被清空/覆盖。
  summarizeStub.status = 502;
  summarizeStub.body = { ok: false, code: 'SUMMARIZE_FAILED', error: '模型不可用' };
  await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-act="summarize"]').click();
  await settle(s.page, 500);
  const failed = await s.page.evaluate(() => {
    const p = document.querySelector('.mobile-page[data-page="recording-detail"]');
    return {
      err: p?.querySelector('[role="alert"]')?.textContent?.replace(/\s+/g, ' ').trim() || '',
      segs: p?.querySelectorAll('.rm-seg').length || 0,
      toggle: !!p?.querySelector('[data-rm-view="summary"]'),
    };
  });
  ok(`mobile-summary/${tag} 失败负控：显示错误码与原因、原文仍在、成稿入口保留`,
    failed.err.includes('SUMMARIZE_FAILED') && failed.err.includes('模型不可用')
    && failed.segs === 3 && failed.toggle, JSON.stringify(failed));
  await shot(s.page, `recording-mobile-summary-failed-${width}-${tag}`);

  // 刷新后成稿仍在（后端已持久化，GET 详情回带 summary 字段）。
  summarizeStub.status = 200;
  summarizeStub.body = { ok: true, recording: detail };
  await s.page.reload({ waitUntil: 'domcontentloaded' });
  await settle(s.page, 1400);
  await openDetail();
  const persisted = await summaryGeom(s.page);
  await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-view="summary"]').click();
  await settle(s.page, 300);
  const persistedText = await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-summary]').innerText().catch(() => '');
  ok(`mobile-summary/${tag} 刷新后成稿仍在且可切回整理稿`,
    JSON.stringify(persisted.labels) === JSON.stringify(['原文', '整理稿', '重新整理'])
    && persistedText.includes('方案已确认'), JSON.stringify({ labels: persisted.labels, persistedText }));
  ok(`mobile-summary/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

/** 带延迟的整理桩（覆盖夹具即时桩）：用于断言进行中反馈与重复点击只发一次请求。 */
function delayedSummarizeRoute(page, delayMs, getNext) {
  const reqs = [];
  page.route('**/api/recordings/rec-8eff4aea/summarize', async (route) => {
    reqs.push({ method: route.request().method(), body: route.request().postData() || '' });
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, recording: getNext() }),
    });
  });
  return reqs;
}

/** 手机端进行中状态：按钮禁用 + 「整理中…」+ 重复点击只发一次请求（整理与重新整理都覆盖）。 */
async function mobileSummaryBusyPass(browser, width, tag) {
  const { api, applySummary } = summaryApiFixture();
  const s = await createSession(browser, {
    width, height: width <= 320 ? 700 : 844, isMobile: true, hasTouch: true, colorScheme: 'dark', apiStubs: api,
  });
  const nextRef = { rec: null };
  const reqs = delayedSummarizeRoute(s.page, 900, () => nextRef.rec);
  const openDetail = async () => {
    await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    await settle(s.page, 350);
    await s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]').click();
    await settle(s.page, 550);
    await s.page.locator('.mobile-page[data-page="recordings"] [data-rm-open="rec-8eff4aea"]').click();
    await settle(s.page, 650);
  };
  const busySnap = () => s.page.evaluate(() => {
    const p = document.querySelector('.mobile-page[data-page="recording-detail"]');
    const b = p?.querySelector('.rm-summary-row [data-rm-act="summarize"]');
    const btns = [...(p?.querySelectorAll('.rm-summary-row button') || [])];
    const r = b?.getBoundingClientRect();
    return {
      labels: btns.map((x) => x.textContent.trim()),
      disabled: !!b?.disabled,
      segs: p?.querySelectorAll('.rm-seg').length || 0,
      summary: !!p?.querySelector('[data-rm-summary]'),
      clip: b ? (b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1) : false,
      inView: !!r && r.left >= 8 && r.right <= window.innerWidth - 8,
      vw: window.innerWidth,
      scrollW: document.documentElement.scrollWidth,
    };
  });
  const dupClicks = () => s.page.evaluate(() => {
    const p = document.querySelector('.mobile-page[data-page="recording-detail"]');
    const b = p?.querySelector('.rm-summary-row [data-rm-act="summarize"]');
    b?.click(); b?.click();
    p?.querySelector('.rm-summary-row')?.click();
  });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 800);
  await openDetail();

  nextRef.rec = applySummary();
  await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-act="summarize"]').click();
  await settle(s.page, 150);
  const busy1 = await busySnap();
  await dupClicks();
  await settle(s.page, 250);
  const reqsDuring1 = reqs.length;
  ok(`mobile-busy/${tag} w${width} 点「整理」→ 按钮禁用 + 「整理中…」且重复点击不重发`,
    JSON.stringify(busy1.labels) === JSON.stringify(['整理中…']) && busy1.disabled && busy1.segs === 3
    && !busy1.summary && !busy1.clip && busy1.inView && busy1.scrollW <= width && reqsDuring1 === 1,
    JSON.stringify({ busy1, reqsDuring1 }));
  await shot(s.page, `recording-mobile-summary-busy-${width}-${tag}`);
  await settle(s.page, 900);
  const done1 = await busySnap();
  ok(`mobile-busy/${tag} w${width} 整理返回后出成稿且全程只发一次请求`,
    JSON.stringify(done1.labels) === JSON.stringify(['原文', '整理稿', '重新整理']) && done1.summary
    && !done1.disabled && reqs.length === 1, JSON.stringify({ done1, reqs: reqs.length }));

  // 重新整理（成稿已在）：同样禁用 + 整理中… + 不重发；成稿正文在进行中保持可见。
  await s.page.locator('.mobile-page[data-page="recording-detail"] [data-rm-act="summarize"]').click();
  await settle(s.page, 150);
  const busy2 = await busySnap();
  await dupClicks();
  await settle(s.page, 250);
  const reqsDuring2 = reqs.length;
  ok(`mobile-busy/${tag} w${width} 点「重新整理」→ 按钮禁用 + 「整理中…」、成稿不被清空、不重发`,
    JSON.stringify(busy2.labels) === JSON.stringify(['原文', '整理稿', '整理中…']) && busy2.disabled
    && busy2.summary && !busy2.segs && !busy2.clip && busy2.inView && busy2.scrollW <= width
    && reqsDuring2 === 2, JSON.stringify({ busy2, reqsDuring2 }));
  await settle(s.page, 900);
  const done2 = await busySnap();
  ok(`mobile-busy/${tag} w${width} 重新整理返回后恢复三段切换钮且只多发一次请求`,
    JSON.stringify(done2.labels) === JSON.stringify(['原文', '整理稿', '重新整理']) && done2.summary
    && !done2.disabled && reqs.length === 2, JSON.stringify({ done2, reqs: reqs.length }));
  ok(`mobile-busy/${tag} w${width} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

/** 桌面端「整理」小版：入口/切换/负控与手机同源。 */
async function desktopSummaryPass(browser, tag) {
  const { api, summarizeStub, applySummary } = summaryApiFixture();
  const s = await createSession(browser, { width: 1440, height: 900, colorScheme: 'dark', apiStubs: api });
  const calls = [];
  s.page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.pathname === '/api/recordings/rec-8eff4aea/summarize') calls.push({ method: req.method() });
  });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  await openRecordingsPanel(s, `summary-desktop/${tag}`);
  await s.page.locator('[data-recording-open="rec-8eff4aea"]').click();
  await settle(s.page, 700);
  const before = await s.page.evaluate(() => {
    const pane = document.getElementById('recording-doc');
    return {
      labels: [...(pane?.querySelectorAll('.recording-doc-summary-row button') || [])].map((b) => b.textContent.trim()),
      tools: [...(pane?.querySelectorAll('.recording-doc-tool') || [])].map((b) => b.getAttribute('data-recording-act')),
      segs: pane?.querySelectorAll('.recording-doc-seg').length || 0,
    };
  });
  ok(`desktop-summary/${tag} 入口在正文流内且不改右上工具胶囊`,
    JSON.stringify(before.labels) === JSON.stringify(['整理']) && before.segs === 3
    && JSON.stringify(before.tools) === JSON.stringify(['voiceprints', 'terms', 'export']),
    JSON.stringify(before));
  applySummary();
  await s.page.locator('[data-recording-act="summarize"]').click();
  await settle(s.page, 650);
  const after = await s.page.evaluate(() => {
    const pane = document.getElementById('recording-doc');
    return {
      labels: [...(pane?.querySelectorAll('.recording-doc-summary-row button') || [])].map((b) => b.textContent.trim()),
      summaryText: pane?.querySelector('.recording-doc-summary')?.innerText?.replace(/\s+/g, ' ').trim() || '',
      summaryHtml: pane?.querySelector('.recording-doc-summary')?.innerHTML || '',
      segs: pane?.querySelectorAll('.recording-doc-seg').length || 0,
    };
  });
  ok(`desktop-summary/${tag} 点「整理」出成稿并切到整理稿（三段切换钮）`,
    calls.length === 1 && JSON.stringify(after.labels) === JSON.stringify(['原文', '整理稿', '重新整理'])
    && after.summaryText.includes('方案已确认') && /<strong>/i.test(after.summaryHtml) && after.segs === 0,
    JSON.stringify({ calls, after: { ...after, summaryHtml: after.summaryHtml.slice(0, 120) } }));
  await shot(s.page, `recording-desktop-summary-after-${tag}`);
  await s.page.locator('[data-rec-view="original"]').click();
  await settle(s.page, 250);
  ok(`desktop-summary/${tag} 切回原文逐句仍在`,
    await s.page.locator('#recording-doc .recording-doc-seg').count() === 3
    && await s.page.locator('#recording-doc .recording-doc-summary').count() === 0);
  summarizeStub.status = 502;
  summarizeStub.body = { ok: false, code: 'SUMMARIZE_FAILED', error: '模型不可用' };
  await s.page.locator('[data-recording-act="summarize"]').click();
  await settle(s.page, 500);
  const failed = await s.page.evaluate(() => {
    const pane = document.getElementById('recording-doc');
    return {
      alert: pane?.querySelector('[role="alert"]')?.textContent?.replace(/\s+/g, ' ').trim() || '',
      segs: pane?.querySelectorAll('.recording-doc-seg').length || 0,
    };
  });
  ok(`desktop-summary/${tag} 失败负控：报错且原转写不动`,
    failed.alert.includes('SUMMARIZE_FAILED') && failed.alert.includes('模型不可用') && failed.segs === 3,
    JSON.stringify(failed));
  ok(`desktop-summary/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

/** 桌面端进行中状态：按钮禁用 + 「整理中…」+ 重复点击只发一次请求；不进右上工具栏胶囊。 */
async function desktopSummaryBusyPass(browser, tag) {
  const { api, applySummary } = summaryApiFixture();
  const s = await createSession(browser, { width: 1440, height: 900, colorScheme: 'dark', apiStubs: api });
  const nextRef = { rec: null };
  const reqs = delayedSummarizeRoute(s.page, 900, () => nextRef.rec);
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  await openRecordingsPanel(s, `summary-desktop-busy/${tag}`);
  await s.page.locator('[data-recording-open="rec-8eff4aea"]').click();
  await settle(s.page, 700);
  const snap = () => s.page.evaluate(() => {
    const pane = document.getElementById('recording-doc');
    const b = pane?.querySelector('.recording-doc-summary-row [data-recording-act="summarize"]');
    return {
      labels: [...(pane?.querySelectorAll('.recording-doc-summary-row button') || [])].map((x) => x.textContent.trim()),
      disabled: !!b?.disabled,
      segs: pane?.querySelectorAll('.recording-doc-seg').length || 0,
      summaryText: pane?.querySelector('.recording-doc-summary')?.innerText?.replace(/\s+/g, ' ').trim() || '',
      tools: [...(pane?.querySelectorAll('.recording-doc-tool') || [])].map((x) => x.getAttribute('data-recording-act')),
    };
  });
  nextRef.rec = applySummary();
  await s.page.locator('[data-recording-act="summarize"]').click();
  await settle(s.page, 150);
  const busy = await snap();
  await s.page.evaluate(() => {
    const b = document.querySelector('.recording-doc-summary-row [data-recording-act="summarize"]');
    b?.click(); b?.click();
    document.querySelector('.recording-doc-summary-row')?.click();
  });
  await settle(s.page, 250);
  const reqsDuring = reqs.length;
  ok(`desktop-busy/${tag} 点「整理」→ 按钮禁用 + 「整理中…」、重复点击不重发、右上工具胶囊不变`,
    JSON.stringify(busy.labels) === JSON.stringify(['整理中…']) && busy.disabled && busy.segs === 3
    && !busy.summaryText && JSON.stringify(busy.tools) === JSON.stringify(['voiceprints', 'terms', 'export'])
    && reqsDuring === 1, JSON.stringify({ busy, reqsDuring }));
  await settle(s.page, 900);
  const done = await snap();
  ok(`desktop-busy/${tag} 整理返回后出成稿且全程只发一次请求`,
    JSON.stringify(done.labels) === JSON.stringify(['原文', '整理稿', '重新整理'])
    && done.summaryText.includes('方案已确认') && !done.disabled && reqs.length === 1,
    JSON.stringify({ done, reqs: reqs.length }));
  ok(`desktop-busy/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod);
try {
  await desktopPass(browser, 'dark', 'dark');
  await desktopPass(browser, 'light', 'light');
  await settingsCopyPass(browser, 'dark', 'dark');
  await settingsCopyPass(browser, 'light', 'light');
  await desktopStatesPass(browser, 'dark', 'dark');
  await desktopStatesPass(browser, 'light', 'light');
  await autoStopPass(browser, 'dark');
  await mobilePass(browser, 'dark', 'dark');
  await mobilePass(browser, 'light', 'light');
  await mobileSummaryPass(browser, 390, 'dark');
  await mobileSummaryPass(browser, 320, 'dark');
  await mobileSummaryBusyPass(browser, 390, 'dark');
  await mobileSummaryBusyPass(browser, 320, 'dark');
  await desktopSummaryPass(browser, 'dark');
  await desktopSummaryBusyPass(browser, 'dark');
  console.log(`\nrecording-panel-ui: ${checks} PASS`);
} finally {
  await browser.close();
}
