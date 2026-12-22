// recording-ui-redesign.spec.mjs — 录音 UI 改版（作者 2026-12-19 样机验收 → B 批实现）
// 零端口真实页面闸：手机 390×844（01 列表默认 / 02a 左滑三钮 / 03 行内确认 / 04 直录锁 /
// 05 文稿悬浮胶囊 / 06a 引擎底卡 / 06b 说话人底卡 / 08 长按原位菜单）与桌面 1440×900
// （10 侧栏卡片盒 / hover ⋯ / 11 右键菜单 / 11b 重命名居中卡 / 11c 横拖三钮 / 11d 删除确认卡 /
// 12 文稿转发 FAB）亮/暗两轮；把样机 audit.mjs 的几何与对比度口径落成断言。
// 可选 RECORDING_UI_SHOTS=<dir> 落亮/暗真实页面截图。
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import {
  loadPlaywright, launchBrowser, createSession, settle,
} from '../scripts/lib/visual-harness.mjs';
// #5766：统一转发图标单源（forwardIcon.js 零 import 叶子，node 可直引）——「多处是
// 同一枚」的机械断言读 data-icon + path d 全等，不再依赖 lucide 几何比对
//（#5454 后全站换曲线箭头，旧 lucide 比对已 stale：pristine 815d9cc17 即红）。
import { FORWARD_ICON_PATH } from '../src/main/resources/web/js/forwardIcon.js';
const FWD_PATH_JSON = JSON.stringify(FORWARD_ICON_PATH);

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

const NOW = Date.now();
const BASE = {
  createdAtMs: NOW - 120_000, updatedAtMs: NOW - 60_000, progress: 100, etaS: null,
  engineId: 'reng-07b3ea6a', engineName: 'Kai 自托管转写（MOSS）', usedBackupEngine: false,
  audioPath: 'recordings/a.wav', sourceUrl: null, mimeType: null, sizeBytes: 1440044, durationS: 45,
  error: null, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true },
  truncated: false, hotwords: [], projectId: 'stand', speakerCount: 2, segmentCount: 3,
};
const RUNNING = { ...BASE, id: 'rec-running', title: '组会 · 项目进展同步', status: 'running', progress: 45, etaS: 12, segmentCount: 0, createdAtMs: NOW - 60_000 };
const DONE1 = { ...BASE, id: 'rec-8eff4aea', title: '上线验证 2026-12-15 #5 真实双人对话 45s（勿删）', status: 'completed' };
const DONE2 = { ...BASE, id: 'rec-2', title: '客户访谈 · 第 3 次回访', status: 'completed', createdAtMs: NOW - 180_000, durationS: 18 };
const SEG = [
  { start: 0, end: 12, speaker: 'S01', text: '这次上线验证先看登录链路和录音面板，两个地方都要在真机上走一遍。' },
  { start: 13, end: 25, speaker: 'S02', text: '登录链路我已经验过了，录音面板这边还差移动端的左滑和删除确认。' },
];
const DETAIL = {
  ...DONE1, segments: SEG, speakerNames: {}, autoNamedBy: {},
  speakerProfiles: [
    { speaker: 'S01', speechS: 36, embeddingModel: 'x', dims: 192 },
    { speaker: 'S02', speechS: 6, embeddingModel: 'x', dims: 192 },
  ],
  remoteTaskId: null, lastProbeOkMs: 1,
};
const ENGINE = {
  id: 'reng-07b3ea6a', name: 'Kai 自托管转写（MOSS）', protocol: 'openai',
  endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions', model: 'M', hasKey: true,
  appId: null, maxDurationS: null, timeoutS: 3600, ssdVersion: 200, createdAtMs: 1, role: 'default',
};
const API = {
  '/api/recordings/rec-8eff4aea': { body: { ok: true, recording: DETAIL } },
  '/api/recordings': { body: { ok: true, recordings: [RUNNING, DONE1, DONE2] } },
  '/api/recordings/captures': { body: { ok: true, captureId: 'cap-00000001', createdAtMs: 1797295762521, captures: [] } },
  '/api/recording-engines/reng-07b3ea6a/test': { body: { ok: true, capabilities: { diarization: true, timestamps: true, terms: true, voiceprint: true }, latencyMs: 120, detail: 'health ok', maxDurationS: 14400, capabilitySource: 'health' } },
  '/api/recording-engines': { body: { ok: true, engines: [ENGINE, { ...ENGINE, id: 'reng-second', name: '火山引擎录音转写', role: 'backup' }], defaultEngineId: 'reng-07b3ea6a', backupEngineId: null, voiceprintThreshold: 0.6, voiceprintMinSpeechS: 30 } },
  '/api/voiceprints': { body: { ok: true, voiceprints: [], threshold: 0.6, minSpeechS: 30 } },
  '/api/projects': { body: { ok: true, projects: [{ name: 'stand', description: '主工程' }, { name: 'kai', description: '' }] } },
  '/api/stt/status': { body: { ok: true, configured: false } },
  '/api/plugins': { body: { ok: true, plugins: [] } },
  // 画布席位与页签存档：不打桩则 canvas.js 席位申请失败，右下会出现「页签存档同步失败」胶囊
  // 噪声（真实实例恒授予 writer），干扰截图对照。
  '/api/canvas-writer/claim': { body: { role: 'writer', epoch: 1 } },
  '/api/canvas-writer/release': { status: 204 },
  '/api/canvas-writer': { body: { role: 'writer', epoch: 1 } },
  '/api/canvas-tabs': { body: { ok: true, version: 1 } },
};

/** 用户可见文案里不得出现的内部术语（引擎短名已剥括号，MOSS 不应外露）。 */
const INTERNAL_TERMS_RE = /MOSS|ALREADY_RUNNING|embedding|campplus|\bdims\b/i;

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

/** 对比度采样（同样机 audit.mjs 口径：祖先底色按 alpha 自底向上合成，支持 color(srgb …)）。 */
async function contrastOf(page, selectors) {
  return page.evaluate((sels) => {
    const vis = (el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const parseC = (s) => {
      let m = String(s).match(/^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)$/);
      if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      m = String(s).match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/);
      if (m) return [Number(m[1]) * 255, Number(m[2]) * 255, Number(m[3]) * 255, m[4] === undefined ? 1 : Number(m[4])];
      return null;
    };
    const lum = (rgb) => {
      const f = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
    };
    const effBg = (el) => {
      const layers = [];
      for (let p = el; p; p = p.parentElement) {
        const c = parseC(getComputedStyle(p).backgroundColor);
        if (c && c[3] > 0) layers.push(c);
      }
      let base = [255, 255, 255];
      for (let i = layers.length - 1; i >= 0; i--) {
        const [r, g, b, a] = layers[i];
        base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)];
      }
      return base;
    };
    return sels.map((sel) => {
      const el = [...document.querySelectorAll(sel)].find(vis);
      if (!el) return { sel, found: false };
      const cs = getComputedStyle(el);
      const fg = parseC(cs.color);
      const bg = effBg(el);
      if (!fg) return { sel, found: true, ratio: null, color: cs.color };
      const a = fg[3];
      const rgb = [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
      const l1 = lum(rgb);
      const l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      return {
        sel, found: true, ratio: Number(ratio.toFixed(2)), color: cs.color,
        bg: `rgb(${bg.map((v) => Math.round(v)).join(', ')})`,
        fontSize: cs.fontSize, fontWeight: cs.fontWeight,
        text: (el.textContent || '').trim().slice(0, 16),
      };
    });
  }, selectors);
}

function assertContrast(list, label, min = 4.0) {
  for (const c of list) {
    ok(`${label} 对比度 ${c.sel} ≥ ${min}`, c.found && typeof c.ratio === 'number' && c.ratio >= min, JSON.stringify(c));
  }
}

const RECT_FN = `(el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; }`;

async function dragRow(page, sel, dx = -240) {
  const row = page.locator(sel);
  await row.scrollIntoViewIfNeeded();
  const b = await row.boundingBox();
  const sx = b.x + b.width - 24;
  const y = b.y + b.height / 2;
  await page.mouse.move(sx, y);
  await page.mouse.down();
  await page.mouse.move(sx + dx, y, { steps: 14 });
  await page.mouse.up();
  await settle(page, 420);
}

async function mobilePass(browser, colorScheme, tag) {
  const s = await createSession(browser, { width: 390, height: 844, isMobile: true, hasTouch: true, colorScheme, apiStubs: API });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
  await settle(s.page, 400);
  await s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]').click();
  await settle(s.page, 800);

  // ── 01 默认列表：无卡片盒 + 内距 16 + 底部居中悬浮「开始录音」 ──
  const init = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const page = document.querySelector('.mobile-page[data-page="recordings"]');
    const fab = page.querySelector('.rm-fab-primary.stand-fab--bc');
    const dock = document.getElementById('mobile-dock');
    const list = page.querySelector('.rm-list');
    const body = page.querySelector('.mobile-page-body');
    const rows = [...page.querySelectorAll('.rm-row')];
    const running = page.querySelector('.rm-row[data-rm-row="rec-running"]');
    const done2 = page.querySelector('.rm-row[data-rm-row="rec-2"]');
    const cs = getComputedStyle(list);
    return {
      rowIds: rows.map((r) => r.getAttribute('data-rm-row')),
      runningNote: running?.querySelector('.rm-row-note')?.textContent?.trim() || '',
      fab: rect(fab), fabHidden: !!fab?.hidden,
      dock: rect(dock),
      bodyPB: parseFloat(getComputedStyle(body).paddingBottom) || 0,
      // #5766：滚域视口让位档 —— 页体盒子（margin 让位）止于 FAB 带上方。
      bodyMB: parseFloat(getComputedStyle(body).marginBottom) || 0,
      bodyBottom: Math.round(body.getBoundingClientRect().bottom * 100) / 100,
      padL: parseFloat(cs.paddingLeft), padR: parseFloat(cs.paddingRight),
      contentLeft: done2 ? Math.round(done2.querySelector('.rm-row-open').getBoundingClientRect().left) : null,
      done2H: done2 ? Math.round(done2.getBoundingClientRect().height * 100) / 100 : 0,
      overflowX: document.documentElement.scrollWidth - innerWidth,
      pageOverflowX: page.scrollWidth - page.clientWidth,
      text: page.innerText,
      fabLabel: (fab?.textContent || '').trim(),
    };
  })()`);
  ok(`mobile/${tag} 列表行序（运行中置顶，其余按时间倒序）`, JSON.stringify(init.rowIds) === JSON.stringify(['rec-running', 'rec-8eff4aea', 'rec-2']), JSON.stringify(init.rowIds));
  ok(`mobile/${tag} 运行中行说明「进行中，完成后可删除」`, init.runningNote.includes('进行中，完成后可删除'), init.runningNote);
  ok(`mobile/${tag} 列表横内距 16 / 行内容左缘 16`, Math.abs(init.padL - 16) <= 0.5 && Math.abs(init.padR - 16) <= 0.5 && Math.abs(init.contentLeft - 16) <= 1, JSON.stringify({ padL: init.padL, padR: init.padR, contentLeft: init.contentLeft }));
  ok(`mobile/${tag} 底部居中悬浮「开始录音」FAB`,
    !init.fabHidden && init.fab && Math.abs((init.fab.x + init.fab.w / 2) - 195) <= 0.75
      && init.fab.x >= 16 && 390 - init.fab.right >= 16 && init.fab.h >= 36 && init.fabLabel.includes('开始录音'),
    JSON.stringify({ fab: init.fab, fabLabel: init.fabLabel }));
  ok(`mobile/${tag} FAB 与 dock 不相交且留缝 ≥8`, init.fab && init.dock && init.dock.y - init.fab.bottom >= 8, JSON.stringify({ fab: init.fab, dock: init.dock }));
  // #5766（作者令 2026-12-22「悬浮开始录音按钮压字，修掉重叠」）：旧「scroll-end 末端
  // 垫底」只保证滚到底时末行完整，中途内容仍从浮钮下穿过（作者实拍）。改为**滚域视口
  // 让位**：页体盒子（margin 让位 ≥80）直接止于 FAB 带上方——任何滚动位都不压字。
  ok(`mobile/${tag} FAB 不压行：页体盒子止于 FAB 带上方（margin ≥80）`,
    init.bodyMB >= 80 && init.fab && init.bodyBottom <= init.fab.y + 1,
    JSON.stringify({ bodyMB: init.bodyMB, bodyBottom: init.bodyBottom, fabTop: init.fab && init.fab.y }));
  ok(`mobile/${tag} 无横向溢出`, init.overflowX <= 0 && init.pageOverflowX <= 1, JSON.stringify({ overflowX: init.overflowX, pageOverflowX: init.pageOverflowX }));
  ok(`mobile/${tag} 列表无内部术语`, !INTERNAL_TERMS_RE.test(init.text), (init.text.match(INTERNAL_TERMS_RE) || [''])[0]);
  assertContrast(await contrastOf(s.page, [
    '.rm-row[data-rm-row="rec-2"] .rm-row-title',
    '.rm-row[data-rm-row="rec-2"] .rm-row-meta',
    '.rm-row[data-rm-row="rec-2"] .rm-row-status',
    '.rm-row[data-rm-row="rec-running"] .rm-row-note',
    '.rm-fab-primary.stand-fab--bc',
  ]), `mobile/${tag} 列表`);
  await shot(s.page, `01-list-default-${tag}`);

  // ── 02a 左滑三钮横排（重命名 / 交给智能体 / 删除） ──
  await dragRow(s.page, '.rm-row[data-rm-row="rec-2"]', -240);
  const opened = await s.page.evaluate(`(() => {
    const row = document.querySelector('.rm-row[data-rm-row="rec-2"]');
    const btns = [...row.querySelectorAll('.swipe-actions .swipe-btn')].filter((b) => !b.hidden);
    const act = row.querySelector('.swipe-actions');
    const content = row.querySelector('.swipe-content');
    const title = row.querySelector('.rm-row-title');
    const meta = row.querySelector('.rm-row-meta');
    return {
      open: row.classList.contains('is-open'),
      h: Math.round(row.getBoundingClientRect().height * 100) / 100,
      btns: btns.map((b) => ({
        key: b.getAttribute('data-swipe-action'),
        w: Math.round(b.getBoundingClientRect().width),
        text: b.querySelector('.swipe-btn-label')?.textContent?.trim() || '',
        cls: b.className,
      })),
      actRight: Math.round(act.getBoundingClientRect().right),
      titleWS: getComputedStyle(title).whiteSpace,
      titleOverflow: getComputedStyle(title).textOverflow,
      metaOverflow: getComputedStyle(meta).textOverflow,
      contentTransition: getComputedStyle(content).transitionDuration,
      contentTransform: content.style.transform,
      contentMarginRight: parseFloat(content.style.marginRight) || 0,
      contentLeft: Math.round(content.getBoundingClientRect().left),
    };
  })()`);
  ok(`mobile/${tag} 左滑打开三钮横排`, opened.open && opened.btns.length === 3
    && JSON.stringify(opened.btns.map((b) => b.key)) === JSON.stringify(['rename', 'forward', 'delete'])
    && JSON.stringify(opened.btns.map((b) => b.text)) === JSON.stringify(['重命名', '交给智能体', '删除'])
    && opened.btns.every((b) => Math.abs(b.w - 84) <= 1)
    && /swipe-btn--danger/.test(opened.btns[2].cls), JSON.stringify(opened.btns));
  // #5766：左滑转发钮 = 全站统一曲线箭头（RECORDING_ICON.forward → forwardIcon.js 单源，
  // data-icon 机械断言，替代「各处手抄 path」的旧状态）。
  const swipeFwd = await s.page.evaluate(`(() => {
    const svg = document.querySelector('.rm-row[data-rm-row="rec-2"] [data-swipe-action="forward"] .swipe-btn-icon svg');
    return !!svg && svg.getAttribute('data-icon') === 'forward-entry'
      && (svg.querySelector('path')?.getAttribute('d') || '') === ${FWD_PATH_JSON};
  })()`);
  ok(`mobile/${tag} 左滑转发钮 = 统一曲线箭头（forward-entry 单源）`, swipeFwd);
  ok(`mobile/${tag} 左滑行高恒定（开前=${init.done2H} 开后=${opened.h}）`, Math.abs(opened.h - init.done2H) <= 1, JSON.stringify({ closed: init.done2H, open: opened.h }));
  ok(`mobile/${tag} 左滑内容单行省略不重排`, opened.titleWS === 'nowrap' && opened.titleOverflow === 'ellipsis' && opened.metaOverflow === 'ellipsis', JSON.stringify({ titleWS: opened.titleWS, titleOverflow: opened.titleOverflow, metaOverflow: opened.metaOverflow }));
  ok(`mobile/${tag} 左滑操作栏右缘 16px`, Math.abs(opened.actRight - 374) <= 1, String(opened.actRight));
  ok(`mobile/${tag} reduced-motion 无位移过渡`, opened.contentTransition === '0s' && !opened.contentTransform && opened.contentLeft === 16, JSON.stringify({ transition: opened.contentTransition, transform: opened.contentTransform, contentLeft: opened.contentLeft }));
  assertContrast(await contrastOf(s.page, ['.swipe-btn--neutral', '.swipe-btn--danger']), `mobile/${tag} 左滑三钮`);
  await shot(s.page, `02a-swipe-3buttons-${tag}`);

  // 另一行滑开自动合上（互斥）
  await dragRow(s.page, '.rm-row[data-rm-row="rec-8eff4aea"]', -240);
  const excl = await s.page.evaluate(() => ({
    d2: document.querySelector('.rm-row[data-rm-row="rec-2"]').classList.contains('is-open'),
    d1: document.querySelector('.rm-row[data-rm-row="rec-8eff4aea"]').classList.contains('is-open'),
    openCount: document.querySelectorAll('.rm-row.is-open').length,
  }));
  ok(`mobile/${tag} 另一行滑开自动合上（全局单开）`, !excl.d2 && excl.d1 && excl.openCount === 1, JSON.stringify(excl));

  // 点空白收回
  await s.page.evaluate(() => {
    const g = document.querySelector('.rm-glabel');
    const b = g.getBoundingClientRect();
    g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, clientX: 40, clientY: b.top + 5, pointerType: 'touch' }));
  });
  await settle(s.page, 300);
  ok(`mobile/${tag} 点空白收回左滑`, await s.page.evaluate(() => document.querySelectorAll('.rm-row.is-open').length === 0));

  // ── 03 行内删除确认（取消 68 + 确认删除 112，行高不变） ──
  await dragRow(s.page, '.rm-row[data-rm-row="rec-2"]', -240);
  const hBefore = await s.page.evaluate(() => Math.round(document.querySelector('.rm-row[data-rm-row="rec-2"]').getBoundingClientRect().height * 100) / 100);
  await s.page.locator('.rm-row[data-rm-row="rec-2"] [data-swipe-action="delete"]').click();
  await settle(s.page, 400);
  const confirm = await s.page.evaluate(`(() => {
    const row = document.querySelector('.rm-row[data-rm-row="rec-2"]');
    const btns = [...row.querySelectorAll('.swipe-actions .swipe-btn')].filter((b) => !b.hidden);
    const act = row.querySelector('.swipe-actions');
    return {
      confirming: row.classList.contains('is-confirming'),
      h: Math.round(row.getBoundingClientRect().height * 100) / 100,
      actRight: Math.round(act.getBoundingClientRect().right),
      btns: btns.map((b) => ({
        key: b.getAttribute('data-swipe-action'),
        text: b.querySelector('.swipe-btn-label')?.textContent?.trim() || '',
        w: Math.round(b.getBoundingClientRect().width),
        cls: b.className,
      })),
      oldHidden: [...row.querySelectorAll('.swipe-actions .swipe-btn[data-swipe-action="rename"], .swipe-actions .swipe-btn[data-swipe-action="forward"], .swipe-actions .swipe-btn[data-swipe-action="delete"]')].every((b) => b.hidden),
    };
  })()`);
  ok(`mobile/${tag} 行内确认=取消 68 + 确认删除 112（旧三钮隐藏）`,
    confirm.confirming && confirm.btns.length === 2
      && JSON.stringify(confirm.btns.map((b) => b.key)) === JSON.stringify(['cancel', 'confirm'])
      && JSON.stringify(confirm.btns.map((b) => b.text)) === JSON.stringify(['取消', '确认删除'])
      && Math.abs(confirm.btns[0].w - 68) <= 1 && Math.abs(confirm.btns[1].w - 112) <= 1
      && confirm.oldHidden, JSON.stringify(confirm));
  ok(`mobile/${tag} 行内确认行高不变（${hBefore}→${confirm.h}）`, Math.abs(confirm.h - hBefore) <= 1, JSON.stringify({ hBefore, h: confirm.h }));
  ok(`mobile/${tag} 行内确认操作栏右缘 16px`, Math.abs(confirm.actRight - 374) <= 1, String(confirm.actRight));
  assertContrast(await contrastOf(s.page, ['.swipe-btn--confirm', '.swipe-btn--cancel']), `mobile/${tag} 行内确认`);
  await shot(s.page, `03-inline-confirm-${tag}`);
  await s.page.locator('.rm-row[data-rm-row="rec-2"] [data-swipe-action="cancel"]').click();
  await settle(s.page, 350);
  const afterCancel = await s.page.evaluate(() => {
    const row = document.querySelector('.rm-row[data-rm-row="rec-2"]');
    const btns = [...row.querySelectorAll('.swipe-actions .swipe-btn')].filter((b) => !b.hidden);
    return { isOpen: row.classList.contains('is-open'), confirming: row.classList.contains('is-confirming'), keys: btns.map((b) => b.getAttribute('data-swipe-action')) };
  });
  ok(`mobile/${tag} 行内确认点取消回到三钮`, afterCancel.isOpen && !afterCancel.confirming && JSON.stringify(afterCancel.keys) === JSON.stringify(['rename', 'forward', 'delete']), JSON.stringify(afterCancel));
  await s.page.evaluate(() => {
    const g = document.querySelector('.rm-glabel');
    const b = g.getBoundingClientRect();
    g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 10, clientX: 40, clientY: b.top + 5, pointerType: 'touch' }));
  });
  await settle(s.page, 300);

  // ── 08 长按原位菜单（整行替换 / 不带标题 / 两侧 16 / 不透明 surface / 4 钮 / 不压邻行） ──
  await s.page.evaluate(() => {
    const row = document.querySelector('.rm-row[data-rm-row="rec-2"]');
    const b = row.getBoundingClientRect();
    row.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, pointerId: 21, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, pointerType: 'touch', isPrimary: true,
    }));
  });
  await settle(s.page, 680);
  const menu = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const row = document.querySelector('.rm-row[data-rm-row="rec-2"]');
    const menu = row?.querySelector('.rm-inline-menu');
    const others = [...document.querySelectorAll('.rm-row:not(.is-menu), .rm-vp-row, .rm-glabel')].filter((e) => {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = e.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    }).map((e) => rect(e));
    return {
      isMenu: !!row?.classList.contains('is-menu'),
      row: rect(row), menu: rect(menu),
      bg: menu ? getComputedStyle(menu).backgroundColor : '',
      radius: menu ? parseFloat(getComputedStyle(menu).borderRadius) || 0 : 0,
      shadow: menu ? getComputedStyle(menu).boxShadow : 'none',
      headCount: menu ? menu.querySelectorAll('h1,h2,h3,h4,.rm-sheet-title,.rm-inline-menu-title').length : -1,
      btnCount: menu ? menu.querySelectorAll('button').length : 0,
      btns: menu ? [...menu.querySelectorAll('button')].map((b) => ({
        text: b.textContent.trim(), act: b.getAttribute('data-rm-menu-act'),
        danger: b.classList.contains('danger'), disabled: b.disabled,
        w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height),
      })) : [],
      contentVis: row ? getComputedStyle(row.querySelector('.swipe-content')).visibility : '',
      others,
    };
  })()`);
  const bgAlpha = (() => {
    const m = menu.bg.match(/^rgba?\(([^)]+)\)$/);
    if (!m) return 0;
    const parts = m[1].split(/[,\s/]+/).filter(Boolean);
    return parts.length > 3 ? Number(parts[3]) : 1;
  })();
  ok(`mobile/${tag} 长按原位菜单整行替换占满原行盒`,
    menu.isMenu && menu.menu && menu.row
      && Math.abs(menu.menu.x - 16) <= 1 && Math.abs(menu.menu.right - 374) <= 1
      && Math.abs(menu.menu.h - menu.row.h) <= 1
      && menu.menu.y >= menu.row.y - 1 && menu.menu.bottom <= menu.row.bottom + 1
      && menu.contentVis === 'hidden',
    JSON.stringify({ row: menu.row, menu: menu.menu, contentVis: menu.contentVis }));
  ok(`mobile/${tag} 长按菜单不透明 surface + 圆角 + 浮影`, bgAlpha >= 1 && menu.radius > 0 && menu.shadow !== 'none', JSON.stringify({ bg: menu.bg, radius: menu.radius, shadow: menu.shadow }));
  ok(`mobile/${tag} 长按菜单不带标题 + 4 钮等宽横排`,
    menu.headCount === 0 && menu.btnCount === 4
      && JSON.stringify(menu.btns.map((b) => b.text)) === JSON.stringify(['重命名', '交给智能体', '导出', '删除'])
      && JSON.stringify(menu.btns.map((b) => b.act)) === JSON.stringify(['rename', 'forward', 'export', 'delete'])
      && menu.btns[3].danger && menu.btns.every((b) => !b.disabled)
      && menu.btns.every((b) => Math.abs(b.w - menu.btns[0].w) <= 1),
    JSON.stringify(menu.btns));
  const overlapRows = (() => {
    const m = menu.menu;
    let sum = 0;
    for (const r of menu.others) {
      const w = Math.min(m.right, r.right) - Math.max(m.x, r.x);
      const h = Math.min(m.bottom, r.bottom) - Math.max(m.y, r.y);
      if (w > 0 && h > 0) sum += w * h;
    }
    return sum;
  })();
  ok(`mobile/${tag} 长按菜单不压邻行/其他行`, overlapRows === 0, String(overlapRows));
  assertContrast(await contrastOf(s.page, ['.rm-inline-menu button', '.rm-inline-menu button.danger']), `mobile/${tag} 长按菜单`);
  // #5766：长按菜单转发钮 = 统一曲线箭头（RECORDING_ICON.forward → forwardIcon.js 单源）。
  const menuFwd = await s.page.evaluate(`(() => {
    const svg = document.querySelector('.rm-inline-menu [data-rm-menu-act="forward"] svg');
    return !!svg && svg.getAttribute('data-icon') === 'forward-entry'
      && (svg.querySelector('path')?.getAttribute('d') || '') === ${FWD_PATH_JSON};
  })()`);
  ok(`mobile/${tag} 长按菜单转发钮 = 统一曲线箭头（forward-entry 单源）`, menuFwd);
  await shot(s.page, `08-longpress-menu-${tag}`);

  // 运行中行长按不出菜单
  await s.page.evaluate(() => {
    const row = document.querySelector('.rm-row[data-rm-row="rec-running"]');
    const b = row.getBoundingClientRect();
    row.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, pointerId: 22, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, pointerType: 'touch', isPrimary: true,
    }));
  });
  await settle(s.page, 680);
  ok(`mobile/${tag} 运行中行长按不出菜单`, await s.page.evaluate(() => document.querySelectorAll('.rm-inline-menu').length === 0));

  // 点空白收起长按菜单
  await s.page.evaluate(() => {
    const g = document.querySelector('.rm-glabel');
    const b = g.getBoundingClientRect();
    g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 23, clientX: 40, clientY: b.top + 5, pointerType: 'touch' }));
  });
  await settle(s.page, 300);
  ok(`mobile/${tag} 点空白收起长按菜单`, await s.page.evaluate(() => document.querySelectorAll('.rm-inline-menu').length === 0));

  // ── 04 直录锁态 ──
  await installFakeMic(s.page);
  await s.page.locator('.rm-fab-primary.stand-fab--bc').click();
  await settle(s.page, 500);
  const lock = await s.page.evaluate(`(() => {
    const lb = document.querySelector('.mobile-page[data-page="recordings"] .rm-list-body');
    const cs = lb ? getComputedStyle(lb) : null;
    const fab = document.querySelector('.rm-fab-primary.stand-fab--bc');
    const note = document.querySelector('.rm-lock-note');
    return {
      locked: !!lb?.classList.contains('is-capture-locked'),
      op: cs ? parseFloat(cs.opacity) : null,
      pe: cs?.pointerEvents || '',
      fabHidden: !!fab?.hidden,
      fabDisplay: fab ? getComputedStyle(fab).display : '',
      note: note?.textContent?.trim() || '',
      bar: !!document.querySelector('.recording-capture-bar'),
      stopBtn: !!document.querySelector('[data-rm-capture="stop"]'),
    };
  })()`);
  ok(`mobile/${tag} 直录锁态（列表 opacity 0.42 + pointer-events none）`, lock.locked && Math.abs(lock.op - 0.42) <= 0.01 && lock.pe === 'none', JSON.stringify(lock));
  ok(`mobile/${tag} 直录中 FAB 隐藏 + 锁说明 + 直录条`, lock.fabHidden && lock.fabDisplay === 'none' && lock.note.includes('录音进行中，列表滑动与删除已锁定') && lock.bar && lock.stopBtn, JSON.stringify(lock));
  await shot(s.page, `04-capture-lock-${tag}`);
  await s.page.locator('[data-rm-capture="cancel"]').click();
  await settle(s.page, 450);
  const afterLock = await s.page.evaluate(() => {
    const lb = document.querySelector('.mobile-page[data-page="recordings"] .rm-list-body');
    const fab = document.querySelector('.rm-fab-primary.stand-fab--bc');
    return { locked: !!lb?.classList.contains('is-capture-locked'), fabHidden: !!fab?.hidden, bar: !!document.querySelector('.recording-capture-bar') };
  });
  ok(`mobile/${tag} 取消直录后解锁且 FAB 恢复`, !afterLock.locked && !afterLock.fabHidden && !afterLock.bar, JSON.stringify(afterLock));

  // ── 05 文稿页右下悬浮胶囊（搜索圆钮 + 主按钮 = 统一曲线箭头圆钮） ──
  // #5766：probe 更新至 #5454 后现实（作者 2026-12-19 10:48 裁定②：圆钮仅图标、
  // 文字只进 aria）——旧探针找 .rm-fab-primary-inline 文字钮 + lucide Forward 几何
  // 比对，在 feat/base pristine（815d9cc17）即同 FAIL，属 stale 断言非回归。
  await s.page.locator('[data-rm-open="rec-8eff4aea"]').click();
  await settle(s.page, 700);
  const detail = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const p = document.querySelector('.mobile-page[data-page="recording-detail"]');
    const grp = p?.querySelector('.stand-fab-group');
    const prim = p?.querySelector('.rm-fab-primary');
    const svg = prim?.querySelector('svg');
    const forwardOk = !!svg && svg.getAttribute('data-icon') === 'forward-entry'
      && (svg.querySelector('path')?.getAttribute('d') || '') === ${FWD_PATH_JSON};
    return {
      live: !!p?.classList.contains('live'),
      grpCls: grp?.className || '',
      grp: rect(grp),
      search: rect(p?.querySelector('.rm-fabbar .stand-fab-pill-btn')),
      primary: rect(prim),
      primaryLabel: (prim?.getAttribute('aria-label') || '').trim(),
      forwardOk,
      padL: p ? parseFloat(getComputedStyle(p.querySelector('.rm-detail')).paddingLeft) : 0,
      inlineActions: p ? p.querySelectorAll('.rm-detail-actions, .recording-doc-actions').length : -1,
      chips: p ? p.querySelectorAll('.rm-chip').length : 0,
      vw: innerWidth, vh: innerHeight,
    };
  })()`);
  ok(`mobile/${tag} 文稿页右下悬浮胶囊（搜索圆钮 + 主按钮）`,
    detail.live && /stand-fab-group--br/.test(detail.grpCls) && detail.grp
      && detail.search && Math.abs(detail.search.w - 36) <= 1 && Math.abs(detail.search.h - 36) <= 1
      && detail.primary && detail.primaryLabel === '交给智能体'
      && detail.grp.right <= detail.vw - 8 && detail.grp.bottom <= detail.vh - 8,
    JSON.stringify(detail));
  ok(`mobile/${tag} 主按钮图标 = 统一曲线转发箭头（forward-entry 单源）`, detail.forwardOk, JSON.stringify({ forwardOk: detail.forwardOk, primary: detail.primary }));
  ok(`mobile/${tag} 文稿页内距 16 且无内联动作行`, Math.abs(detail.padL - 16) <= 0.5 && detail.inlineActions === 0 && detail.chips === 2, JSON.stringify({ padL: detail.padL, inlineActions: detail.inlineActions, chips: detail.chips }));
  assertContrast(await contrastOf(s.page, ['.mobile-page[data-page="recording-detail"] .rm-fab-primary']), `mobile/${tag} 文稿悬浮主按钮`);
  await shot(s.page, `05-detail-${tag}`);

  // ── 06a 引擎底卡：点选即生效，只有取消无完成（动作区类名统一 .rm-sheet-actions） ──
  await s.page.locator('.mobile-page[data-page="recording-detail"] .mobile-back-btn').first().click();
  await settle(s.page, 500);
  await s.page.locator('.mobile-page[data-page="recordings"] .rm-engine').click();
  await settle(s.page, 400);
  const engSheet = await s.page.evaluate(() => {
    const sh = document.querySelector('.rm-sheet-wrap.is-open .rm-sheet');
    const acts = [...(sh?.querySelectorAll('.rm-sheet-actions button') || [])];
    return {
      present: !!sh,
      hasBar: !!sh?.querySelector('.rm-sheet-actions'),
      acts: acts.map((b) => ({ text: b.textContent.trim(), cls: b.className, w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) })),
      primaryCount: sh ? sh.querySelectorAll('.rm-sheet-actions .rm-sheet-act--primary').length : -1,
    };
  });
  ok(`mobile/${tag} 引擎底卡动作区统一 .rm-sheet-actions 且只有取消`,
    engSheet.present && engSheet.hasBar && engSheet.acts.length === 1 && engSheet.primaryCount === 0
      && /rm-sheet-act--secondary/.test(engSheet.acts[0].cls) && engSheet.acts[0].text === '取消',
    JSON.stringify(engSheet));
  assertContrast(await contrastOf(s.page, ['.rm-sheet-act--secondary']), `mobile/${tag} 引擎底卡`);
  await shot(s.page, `06a-engine-sheet-${tag}`);
  await s.page.locator('.rm-sheet-actions [data-rm-act="sheet-close"]').click();
  await settle(s.page, 300);

  // ── 06b 说话人底卡：取消（文字钮）+ 保存（sapphire 胶囊 72×40） ──
  await s.page.locator('[data-rm-open="rec-8eff4aea"]').click();
  await settle(s.page, 700);
  await s.page.locator('.mobile-page[data-page="recording-detail"] .rm-chip').first().click();
  await settle(s.page, 400);
  const spSheet = await s.page.evaluate(() => {
    const sh = document.querySelector('.rm-sheet-wrap.is-open .rm-sheet');
    const acts = [...(sh?.querySelectorAll('.rm-sheet-actions button') || [])];
    return {
      present: !!sh,
      acts: acts.map((b) => ({
        text: b.textContent.trim(), cls: b.className,
        w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height),
      })),
    };
  });
  ok(`mobile/${tag} 说话人底卡动作区=取消 + 保存（主按钮 sapphire 胶囊 72×40）`,
    spSheet.present && spSheet.acts.length === 2
      && JSON.stringify(spSheet.acts.map((b) => b.text)) === JSON.stringify(['取消', '保存'])
      && /rm-sheet-act--secondary/.test(spSheet.acts[0].cls) && /rm-sheet-act--primary/.test(spSheet.acts[1].cls)
      && spSheet.acts[1].w >= 72 && Math.abs(spSheet.acts[1].h - 40) <= 1,
    JSON.stringify(spSheet));
  assertContrast(await contrastOf(s.page, ['.rm-sheet-act--secondary', '.rm-sheet-act--primary']), `mobile/${tag} 说话人底卡`);
  await shot(s.page, `06b-speaker-sheet-${tag}`);

  ok(`mobile/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

async function desktopPass(browser, colorScheme, tag) {
  const s = await createSession(browser, { width: 1440, height: 900, colorScheme, apiStubs: API });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  // #5794（作者裁定）：录音入口不再挂数字角标——按钮里不允许有 .activity-badge 槽。
  const badgeProbe = await s.page.evaluate(() => {
    const btn = document.getElementById('recording-btn');
    return { hasBtn: !!btn, hasBadge: btn ? !!btn.querySelector('.activity-badge') : null };
  });
  ok(`desktop/${tag} 录音入口无角标`, badgeProbe.hasBtn && badgeProbe.hasBadge === false, JSON.stringify(badgeProbe));
  await s.page.locator('#recording-btn').click();
  await settle(s.page, 700);

  // ── 10 桌面侧栏卡片盒（保留卡片盒 + 运行中行说明 + hover ⋯） ──
  const side = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const p = document.getElementById('panel-recordings');
    const rows = [...p.querySelectorAll('.recording-row')];
    const running = p.querySelector('.recording-row[data-rec-row="rec-running"]');
    const d2 = p.querySelector('.recording-row[data-rec-row="rec-2"]');
    return {
      rows: rows.length,
      rowIds: rows.map((r) => r.getAttribute('data-rec-row')),
      rowW: d2 ? Math.round(d2.getBoundingClientRect().width) : 0,
      moreDisplay: d2 ? getComputedStyle(d2.querySelector('.row-more')).display : '',
      thumbs: rows.filter((r) => r.querySelector('.recording-item-thumb')).length,
      runningNote: running?.querySelector('.recording-item-note')?.textContent?.trim() || '',
      panel: rect(p),
    };
  })()`);
  ok(`desktop/${tag} 侧栏卡片盒保留（三行、运行中置顶、缩略块在右）`,
    side.rows === 3 && JSON.stringify(side.rowIds) === JSON.stringify(['rec-running', 'rec-8eff4aea', 'rec-2'])
      && side.thumbs === 3 && side.rowW >= 150 && side.rowW <= 230 && side.moreDisplay === 'none',
    JSON.stringify(side));
  ok(`desktop/${tag} 运行中行说明「进行中，完成后可删除」`, side.runningNote.includes('进行中，完成后可删除'), side.runningNote);
  assertContrast(await contrastOf(s.page, [
    '.recording-row[data-rec-row="rec-2"] .recording-item-title',
    '.recording-row[data-rec-row="rec-2"] .recording-item-meta',
    '.recording-item-note',
  ]), `desktop/${tag} 侧栏`);
  await shot(s.page, `10-desktop-sidebar-${tag}`);

  // hover 显示 ⋯ 圆钮（28×28）；#5794（作者裁定）：hover 不得引起文字排版变化——
  // padding-right 在悬停前后必须相等（旧口径 itemPadR >= 30 已随 hover 排版位移一起废除）。
  const rowD2 = s.page.locator('.recording-row[data-rec-row="rec-2"]');
  const restPadR = await rowD2.evaluate((r) => parseFloat(getComputedStyle(r.querySelector('.recording-item')).paddingRight) || 0);
  await rowD2.hover();
  await settle(s.page, 350);
  const hover = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const r = document.querySelector('.recording-row[data-rec-row="rec-2"]');
    const more = r.querySelector('.row-more');
    return { cls: r.className, display: getComputedStyle(more).display, more: rect(more), itemPadR: parseFloat(getComputedStyle(r.querySelector('.recording-item')).paddingRight) || 0 };
  })()`);
  ok(`desktop/${tag} 悬停显示 ⋯ 圆钮（28×28）且不改文字排版`,
    /is-hover/.test(hover.cls) && /flex$/.test(hover.display) && hover.more
      && Math.abs(hover.more.w - 28) <= 1 && Math.abs(hover.more.h - 28) <= 1 && hover.itemPadR === restPadR,
    JSON.stringify({ ...hover, restPadR }));
  await shot(s.page, `10b-desktop-hover-${tag}`);

  // ── 11 右键菜单（4 项：重命名 / 交给智能体 / 导出 Markdown / 删除红字） ──
  const box = await rowD2.boundingBox();
  await s.page.mouse.click(box.x + 80, box.y + box.height / 2, { button: 'right' });
  await settle(s.page, 380);
  const ctx = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const m = document.querySelector('.fm-context-menu');
    const btns = [...(m?.querySelectorAll('button') || [])];
    return {
      present: !!m,
      rect: rect(m),
      items: btns.map((b) => ({ text: b.textContent.trim(), danger: b.classList.contains('danger'), disabled: b.disabled || b.getAttribute('aria-disabled') === 'true' })),
      vw: innerWidth, vh: innerHeight,
    };
  })()`);
  ok(`desktop/${tag} 右键菜单 4 项（重命名/交给智能体/导出 Markdown/删除红字）`,
    ctx.present && ctx.rect && ctx.rect.x >= 0 && ctx.rect.y >= 0 && ctx.rect.right <= ctx.vw && ctx.rect.bottom <= ctx.vh
      && JSON.stringify(ctx.items.map((i) => i.text)) === JSON.stringify(['重命名', '交给智能体', '导出 Markdown', '删除'])
      && ctx.items[3].danger && ctx.items.every((i) => !i.disabled),
    JSON.stringify(ctx));
  assertContrast(await contrastOf(s.page, ['.fm-context-menu button']), `desktop/${tag} 右键菜单`);
  // #5766：右键菜单转发项 = 统一曲线箭头（rowMenuItems iconSvg: FORWARD_ICON，iconSvg 槽优先）。
  const ctxFwd = await s.page.evaluate(`(() => {
    const btns = [...document.querySelectorAll('.fm-context-menu button')];
    const b = btns.find((x) => (x.textContent || '').trim() === '交给智能体');
    const svg = b?.querySelector('svg');
    return !!svg && svg.getAttribute('data-icon') === 'forward-entry'
      && (svg.querySelector('path')?.getAttribute('d') || '') === ${FWD_PATH_JSON};
  })()`);
  ok(`desktop/${tag} 右键菜单转发项 = 统一曲线箭头（forward-entry 单源）`, ctxFwd);
  await shot(s.page, `11-desktop-context-menu-${tag}`);

  // 重命名居中玻璃卡
  await s.page.locator('.fm-context-menu button', { hasText: '重命名' }).first().click();
  await settle(s.page, 380);
  const rename = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const c = document.querySelector('.rm-rename-card');
    const r = rect(c);
    return {
      present: !!c && !!document.querySelector('.rm-rename-overlay'),
      rect: r,
      centered: r ? Math.abs((r.x + r.w / 2) - innerWidth / 2) <= 2 : false,
      title: c?.querySelector('h3')?.textContent?.trim() || '',
      input: c?.querySelector('input')?.value || '',
      btns: [...(c?.querySelectorAll('button') || [])].map((b) => b.textContent.trim()),
    };
  })()`);
  ok(`desktop/${tag} 重命名居中玻璃卡`,
    rename.present && rename.centered && rename.rect && rename.rect.w >= 300 && rename.rect.w <= 360
      && rename.title === '重命名录音' && rename.input === DONE2.title
      && JSON.stringify(rename.btns) === JSON.stringify(['取消', '保存']),
    JSON.stringify(rename));
  await shot(s.page, `11b-desktop-rename-${tag}`);
  await s.page.keyboard.press('Escape');
  await settle(s.page, 300);
  ok(`desktop/${tag} 重命名卡 Esc 关闭`, await s.page.evaluate(() => !document.querySelector('.rm-rename-card')));

  // ── 11c 鼠标横拖三钮（3×36px 图标无文字） ──
  await dragRow(s.page, '.recording-row[data-rec-row="rec-2"]', -140);
  const swipe = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const row = document.querySelector('.recording-row[data-rec-row="rec-2"]');
    const btns = [...row.querySelectorAll('.swipe-actions .swipe-btn')].filter((b) => !b.hidden);
    return {
      open: row.classList.contains('is-open'),
      row: rect(row),
      actRight: row.querySelector('.swipe-actions') ? Math.round(row.querySelector('.swipe-actions').getBoundingClientRect().right) : null,
      btns: btns.map((b) => ({
        key: b.getAttribute('data-swipe-action'),
        w: Math.round(b.getBoundingClientRect().width),
        h: Math.round(b.getBoundingClientRect().height),
        labelDisplay: getComputedStyle(b.querySelector('.swipe-btn-label')).display,
        svg: !!b.querySelector('.swipe-btn-icon svg'),
        // #5766：转发钮 = 统一曲线箭头（forward-entry 单源）。
        fwdEntry: (b.querySelector('.swipe-btn-icon svg')?.getAttribute('data-icon') || '') === 'forward-entry',
      })),
    };
  })()`);
  ok(`desktop/${tag} 鼠标横拖三钮（3×36px 图标无文字）`,
    swipe.open && swipe.btns.length === 3
      && JSON.stringify(swipe.btns.map((b) => b.key)) === JSON.stringify(['more', 'forward', 'delete'])
      && swipe.btns.every((b) => Math.abs(b.w - 36) <= 1 && b.labelDisplay === 'none' && b.svg)
      && swipe.btns.find((b) => b.key === 'forward')?.fwdEntry === true
      && swipe.row && swipe.actRight !== null && Math.abs(swipe.actRight - swipe.row.right) <= 1,
    JSON.stringify(swipe));
  await shot(s.page, `11c-desktop-swipe-${tag}`);

  // 删除 → 居中玻璃确认卡（340 宽居中）
  await s.page.locator('.recording-row[data-rec-row="rec-2"] [data-swipe-action="delete"]').click();
  await settle(s.page, 420);
  const conf = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const c = document.querySelector('.conv-delete-confirm-card');
    const r = rect(c);
    return {
      present: !!c,
      rect: r,
      centered: r ? Math.abs((r.x + r.w / 2) - innerWidth / 2) <= 2 : false,
      title: c?.querySelector('.conv-delete-confirm-title')?.textContent?.trim() || '',
      desc: c?.querySelector('.conv-delete-confirm-desc')?.textContent?.trim() || '',
      btns: [...(c?.querySelectorAll('button') || [])].map((b) => ({ text: b.textContent.trim(), cls: b.className })),
    };
  })()`);
  ok(`desktop/${tag} 删除居中玻璃确认卡（340 宽）`,
    conf.present && conf.centered && conf.rect && Math.abs(conf.rect.w - 340) <= 4
      && conf.title === '删除这条录音？' && conf.desc.includes(DONE2.title) && conf.desc.includes('永久删除')
      && JSON.stringify(conf.btns.map((b) => b.text)) === JSON.stringify(['取消', '确认删除'])
      && /conv-delete-confirm-btn-danger/.test(conf.btns[1].cls),
    JSON.stringify(conf));
  assertContrast(await contrastOf(s.page, ['.conv-delete-confirm-desc', '.conv-delete-confirm-btn-danger']), `desktop/${tag} 删除确认卡`);
  await shot(s.page, `11d-desktop-confirm-${tag}`);
  await s.page.locator('.conv-delete-confirm-btn-cancel').click();
  await settle(s.page, 320);
  ok(`desktop/${tag} 删除确认卡取消关闭`, await s.page.evaluate(() => !document.querySelector('.conv-delete-confirm-card')));

  // ── 12 桌面文稿页：右下 .recording-doc-fab 曲线转发箭头，无内联重试/删除 ──
  await s.page.locator('.recording-row[data-rec-row="rec-8eff4aea"] .recording-item').click();
  await settle(s.page, 800);
  const doc = await s.page.evaluate(`(() => {
    const rect = ${RECT_FN};
    const fab = document.querySelector('.recording-doc-fab');
    const svg = fab?.querySelector('svg');
    // #5766：图标判定改 forwardIcon.js 单源（lucide Forward 几何比对在 #5454 后 stale，
    // pristine feat/base 即红；现在读 data-icon + path d 全等）。
    const forwardOk = !!svg && svg.getAttribute('data-icon') === 'forward-entry'
      && (svg.querySelector('path')?.getAttribute('d') || '') === ${FWD_PATH_JSON};
    return {
      hasDoc: !!document.querySelector('.recording-doc'),
      fab: fab ? { cls: fab.className, label: fab.getAttribute('aria-label') || '', text: (fab.textContent || '').trim(), rect: rect(fab), forwardOk } : null,
      inlineRetry: document.querySelectorAll('.recording-doc-retry').length,
      inlineDelete: document.querySelectorAll('.recording-doc-delete').length,
      inlineActions: document.querySelectorAll('.recording-doc-actions').length,
      vw: innerWidth, vh: innerHeight,
    };
  })()`);
  ok(`desktop/${tag} 文稿页右下 .recording-doc-fab（40×40 曲线转发箭头）`,
    doc.hasDoc && doc.fab && doc.fab.text === '' && doc.fab.label === '交给智能体'
      && Math.abs(doc.fab.rect.w - 40) <= 1 && Math.abs(doc.fab.rect.h - 40) <= 1
      && doc.fab.rect.right <= doc.vw - 8 && doc.fab.rect.bottom <= doc.vh - 8
      && doc.fab.rect.right >= doc.vw - 80 && doc.fab.rect.bottom >= doc.vh - 80
      && doc.fab.forwardOk,
    JSON.stringify(doc));
  ok(`desktop/${tag} 文稿页无内联重试/删除动作行`, doc.inlineRetry === 0 && doc.inlineDelete === 0 && doc.inlineActions === 0, JSON.stringify(doc));
  await shot(s.page, `12-desktop-transcript-${tag}`);

  ok(`desktop/${tag} 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

// #5766：幽灵行优雅降级——列表里点开一条后端已 404（RECORDING_NOT_FOUND）的录音
// ⇒ 行就地移除 + 中性提示（非 rm-note--err 红字），详情不红字报死。单独 session
//（多一行会破既有 pass 的行数/行序断言），只走 light 一轮。
async function ghostPass(browser) {
  const GHOST = { ...DONE1, id: 'rec-ghost', title: '幽灵行 · 他机已删除', createdAtMs: NOW - 240_000 };
  const GHOST_API = {
    ...API,
    '/api/recordings': { body: { ok: true, recordings: [RUNNING, DONE1, DONE2, GHOST] } },
    '/api/recordings/rec-ghost': { status: 404, body: { ok: false, code: 'RECORDING_NOT_FOUND', error: 'unknown recording rec-ghost' } },
  };
  const s = await createSession(browser, { width: 390, height: 844, isMobile: true, hasTouch: true, colorScheme: 'light', apiStubs: GHOST_API });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
  await settle(s.page, 400);
  await s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]').click();
  await settle(s.page, 800);
  const before = await s.page.evaluate(() => [...document.querySelectorAll('.rm-row')].map((r) => r.getAttribute('data-rm-row')));
  ok(`ghost 列表含幽灵行（4 行）`, JSON.stringify(before) === JSON.stringify(['rec-running', 'rec-8eff4aea', 'rec-2', 'rec-ghost']), JSON.stringify(before));
  await s.page.locator('[data-rm-open="rec-ghost"]').click();
  await settle(s.page, 900);
  const after = await s.page.evaluate(() => {
    const rows = [...document.querySelectorAll('.rm-row')].map((r) => r.getAttribute('data-rm-row'));
    const note = document.querySelector('.mobile-page[data-page="recordings"] .rm-note');
    const detailPage = document.querySelector('.mobile-page[data-page="recording-detail"]');
    return {
      rows,
      noteText: note?.textContent?.trim() || '',
      noteErr: !!note?.classList.contains('rm-note--err'),
      backOnList: !detailPage?.classList.contains('live'),
    };
  });
  ok(`ghost 点开后行就地移除（回到 3 行）`,
    JSON.stringify(after.rows) === JSON.stringify(['rec-running', 'rec-8eff4aea', 'rec-2']), JSON.stringify(after.rows));
  ok(`ghost 提示为中性说明（非红字报死）`,
    after.noteText.includes('已不存在') && !after.noteErr, JSON.stringify({ noteText: after.noteText, noteErr: after.noteErr }));
  ok(`ghost 点开不停留详情页`, after.backOnList);
  ok(`ghost 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await shot(s.page, 'ghost-after-light');
  await s.close();
}

// #5794：幽灵删除优雅降级——DELETE 打 404（RECORDING_NOT_FOUND，复刻旧后端/孤儿行
// 残留下的幽灵条目）⇒ 列表滑删不打红字报死：行就地移除。单独 session（不破既有
// pass 的行数断言），只走 light 一轮；harness 的桩匹配不分 method，故用 page.route
// 后注册（优先命中）做 method 感知桩，非 DELETE 回落 harness 桩。
async function ghostDeletePass(browser) {
  const DEL_GHOST = {
    ...DONE1, id: 'rec-del-ghost', title: '幽灵删除 · 后端已清行', status: 'failed',
    error: { code: 'INTERRUPTED', message: 'transcription was interrupted by an engine restart; retry to continue' },
    createdAtMs: NOW - 300_000,
  };
  const DEL_API = {
    ...API,
    '/api/recordings': { body: { ok: true, recordings: [RUNNING, DONE1, DONE2, DEL_GHOST] } },
  };
  const s = await createSession(browser, { width: 390, height: 844, isMobile: true, hasTouch: true, colorScheme: 'light', apiStubs: DEL_API });
  await s.page.route('**/api/recordings/rec-del-ghost', (route) => {
    if (route.request().method() === 'DELETE') {
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, code: 'RECORDING_NOT_FOUND', error: 'unknown recording rec-del-ghost' }) });
    }
    return route.fallback();
  });
  await s.boot({ config: { llm: { providers: {} }, features: { friends: false } } });
  await settle(s.page, 700);
  await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
  await settle(s.page, 400);
  await s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="recordings"]').click();
  await settle(s.page, 800);
  const before = await s.page.evaluate(() => [...document.querySelectorAll('.rm-row')].map((r) => r.getAttribute('data-rm-row')));
  ok(`ghostDelete 列表含幽灵行（4 行）`, JSON.stringify(before) === JSON.stringify(['rec-running', 'rec-8eff4aea', 'rec-2', 'rec-del-ghost']), JSON.stringify(before));
  // 滑删 → 行内确认 → 确认删除（与 03 同一路径）。
  await dragRow(s.page, '.rm-row[data-rm-row="rec-del-ghost"]', -240);
  await s.page.locator('.rm-row[data-rm-row="rec-del-ghost"] [data-swipe-action="delete"]').click();
  await settle(s.page, 400);
  await s.page.locator('.rm-row[data-rm-row="rec-del-ghost"] [data-swipe-action="confirm"]').click();
  await settle(s.page, 900);
  const after = await s.page.evaluate(() => {
    const rows = [...document.querySelectorAll('.rm-row')].map((r) => r.getAttribute('data-rm-row'));
    const note = document.querySelector('.mobile-page[data-page="recordings"] .rm-note');
    return {
      rows,
      noteText: note?.textContent?.trim() || '',
      noteErr: !!note?.classList.contains('rm-note--err'),
    };
  });
  ok(`ghostDelete 幽灵行就地移除（回到 3 行）`,
    JSON.stringify(after.rows) === JSON.stringify(['rec-running', 'rec-8eff4aea', 'rec-2']), JSON.stringify(after.rows));
  ok(`ghostDelete 无红字报死`, !after.noteErr, JSON.stringify(after));
  ok(`ghostDelete 零页面异常`, s.errors.length === 0, JSON.stringify(s.errors));
  await s.close();
}

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod);
try {
  await mobilePass(browser, 'light', 'light');
  await mobilePass(browser, 'dark', 'dark');
  await desktopPass(browser, 'light', 'light');
  await desktopPass(browser, 'dark', 'dark');
  await ghostPass(browser);
  await ghostDeletePass(browser);
  console.log(`\nrecording-ui-redesign: ${checks} PASS`);
} finally {
  await browser.close();
}
