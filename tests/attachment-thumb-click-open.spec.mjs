// attachment-thumb-click-open.spec.mjs — 附件缩略图（图片/视频）点击打开
// （attach-thumb-open 批 2026-12-17）。
//
// 行为判据（改前必红 / 改后必绿）：
//   1) 主输入框待发附件条：图片缩略图点击 → 统一灯箱（图片）；视频附件面点击 →
//      统一灯箱（视频 .nf-lightbox-av）；纯文件（pdf）图标点击不开任何层；✕ 删除
//      真删且不触发打开。
//   2) 消息窗 composer（fmComposer）待发附件：图片 / 视频点击打开同一条灯箱链路；
//      pdf 不变；✕ 删除不误开。
//   3) 引用携带附件组（quoteAttachmentGroup 单一装配点）：图片 / 视频点击打开；
//      pdf 不变；✕ 删除只删该件且不误开。
//   4) AskUser 卡附件区（renderAskAttachments / llmQuestion:false 答面腿）：图片
//      缩略图点击打开（既有保持）；视频芯片点击走视频播放打开；纯文件芯片仍是
//      下载动作；答复附件芯片（askAttachments）点击只开一次（不双开）、✕ 仍可删。
//   5) 非媒体图标（iconOnly 且非图片/视频）行为不变：无 role=button、无 is-clickable。
//   6) 桌面 1440 与手机 375（触摸 tap）两档 + 明/暗主题双档全跑；零页面错误。
//
// 数据面 = 自包含（route 静态 + routeWebSocket 夹具 + /api/nf-ticket & /api/nf-file
// 票据腿）：零后端、零 sbt、零真实实例。
// Run：PW_SELFCONTAINED_ONLY=1 npx playwright test tests/attachment-thumb-click-open.spec.mjs
// 取证：ATTCLICK_EVIDENCE_DIR=<目录> + ATTCLICK_PHASE=before|after
import { test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const WEB = process.env.ATTCLICK_WEB || join(REPO, 'src', 'main', 'resources', 'web');
const OUT_ROOT = process.env.ATTCLICK_EVIDENCE_DIR || join(REPO, 'test-results', 'attach-thumb-click-open');
const PHASE = process.env.ATTCLICK_PHASE || 'after';
const OUT = join(OUT_ROOT, PHASE);
mkdirSync(OUT, { recursive: true });

const SID = 'attclick-session';
const ORIGIN = 'http://localhost:8895';

/* ── 自编码 PNG ─────────────────────────────────────────────────────── */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function solidPng(W, H, rgb) {
  const stride = 1 + W * 3;
  const raw = Buffer.alloc(H * stride);
  for (let y = 0; y < H; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < W; x++) {
      const o = y * stride + 1 + x * 3;
      const band = (y > H * 0.42 && y < H * 0.58);
      raw[o] = band ? 232 : rgb[0];
      raw[o + 1] = band ? 168 : rgb[1];
      raw[o + 2] = band ? 72 : rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
const PNG = solidPng(240, 160, [34, 40, 52]);
const PNG_B64 = PNG.toString('base64');
const PREVIEW = 'data:image/png;base64,' + PNG_B64;

const DIR = '/tmp/attclick-fixture';
const IMG = `${DIR}/shot.png`;
const VIDEO = `${DIR}/clip.mp4`;
const PDF = `${DIR}/notes.pdf`;
const REPLY_IMG = `${DIR}/reply-shot.png`;

const BYTES = new Map([
  [IMG, { mime: 'image/png', body: PNG }],
  [REPLY_IMG, { mime: 'image/png', body: PNG }],
  [VIDEO, { mime: 'video/mp4', body: Buffer.from('fake-mp4-bytes-for-open-check') }],
  [PDF, { mime: 'application/pdf', body: Buffer.from('fixture-pdf') }],
]);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.map': 'application/json',
};

async function readLb(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.nf-lightbox');
    if (!el) return { present: false, on: false };
    const cs = getComputedStyle(el);
    const on = el.classList.contains('on') && cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0;
    const img = el.querySelector('.nf-lightbox-img');
    const av = el.querySelector('.nf-lightbox-av');
    const cv = el.querySelector('.nf-lightbox-canvas');
    return {
      present: true,
      on,
      cls: el.className,
      seq: Number(el.getAttribute('data-nf-open-seq') || 0),
      img: img ? { src: (img.currentSrc || img.src || '').slice(0, 40), complete: img.complete, nat: img.naturalWidth } : null,
      av: av ? { tag: av.tagName, src: (av.currentSrc || av.src || '').slice(0, 50), controls: !!av.controls } : null,
      hasCanvasEntry: !!cv,
      name: (el.querySelector('.nf-lightbox-name') || {}).textContent || '',
    };
  });
}

async function closeLb(page) {
  await page.evaluate(async () => {
    try { const lb = await import('/js/lightbox.js'); lb.closeLightbox(); } catch { /* noop */ }
  });
  await page.waitForTimeout(160);
}

async function shot(page, combo, name, clipSel) {
  let clip;
  if (clipSel) {
    clip = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      const pad = 14;
      return {
        x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad),
        width: Math.min(window.innerWidth - Math.max(0, b.x - pad), b.width + pad * 2),
        height: Math.min(window.innerHeight - Math.max(0, b.y - pad), b.height + pad * 2),
      };
    }, clipSel);
  }
  await page.screenshot({ path: join(OUT, `${PHASE}-${combo}-${name}.png`), ...(clip ? { clip } : {}) });
}

async function activate(page, selector, mobile) {
  const loc = page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  if (mobile) await loc.tap({ timeout: 4000 });
  else await loc.click({ timeout: 4000 });
}

async function expectOpen(page, selector, mobile, wantKind) {
  const seqBefore = await page.evaluate(() => Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0));
  await activate(page, selector, mobile);
  await page.waitForTimeout(350);
  if (wantKind) {
    await page.waitForFunction(() => {
      const el = document.querySelector('.nf-lightbox');
      return !!el && el.classList.contains('on');
    }, null, { timeout: 1200 }).catch(() => {});
  } else {
    await page.waitForTimeout(400);
  }
  const lb = await readLb(page);
  return { lb, seqBefore };
}

async function runCombo(page, combo, mobile) {
  const failures = [];
  const readings = { phase: PHASE, web: WEB, combo, checks: [] };
  page.on('pageerror', (e) => { (readings.pageErrors = readings.pageErrors || []).push(String(e.message).slice(0, 240)); });
  const check = (name, cond, extra = '') => {
    // eslint-disable-next-line no-console
    console.log(`${cond ? 'PASS' : 'FAIL'}  [${combo}] ${name}${extra ? '  — ' + extra : ''}`);
    readings.checks.push({ name, ok: !!cond, extra });
    if (!cond) failures.push(name);
    return !!cond;
  };
  const expectLightbox = (name, res, kind) => {
    const { lb } = res;
    if (kind === 'image') {
      return check(name, lb.on === true && !!lb.img && lb.img.src.length > 0, JSON.stringify(lb));
    }
    if (kind === 'video') {
      return check(name, lb.on === true && !!lb.av && lb.av.tag === 'VIDEO' && lb.av.controls === true && lb.av.src.length > 0, JSON.stringify(lb));
    }
    return check(name, lb.on === false, JSON.stringify(lb));
  };

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    localStorage.removeItem('nebflow_askuser_drafts');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => new Promise(() => {}), configurable: true });
  });

  let ticketSeq = 0;
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p0 = decodeURIComponent(url.pathname);
    const p = p0 === '/' ? '/index.html' : p0;
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      }
      if (p === '/api/nf-ticket') {
        let paths = [];
        try { paths = JSON.parse(route.request().postData() || '{}').paths || []; } catch { paths = []; }
        const tickets = {};
        for (const q of (Array.isArray(paths) ? paths : [])) tickets[q] = { t: 'tk-' + (++ticketSeq), exp: Date.now() + 600000, uses: -1 };
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tickets, rejected: [] }) });
      }
      if (p === '/api/nf-file') {
        const path = url.searchParams.get('path') || '';
        const fx = BYTES.get(path);
        if (!fx) return route.fulfill({ status: 404, body: 'not found' });
        return route.fulfill({ status: 200, contentType: fx.mime, body: fx.body });
      }
      if (p === '/api/askuser/attachments') {
        const b = JSON.stringify({ ok: true, path: REPLY_IMG, sha256: 'fixture-sha', seq: 1, mime: 'image/png', size: PNG.length });
        return route.fulfill({ status: 200, contentType: 'application/json', body: b });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0, total: 0 }));
      else if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    });
  });

  await page.goto(ORIGIN + '/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 25000 });
  await page.waitForTimeout(700);
  if (mobile) {
    // 手机层默认停在消息列表页：#main（输入条 / 会话）被 #mobile-pages 覆盖，
    // 必须走既有导航入口切到 chat 页，触摸点击才落得到真实控件上。
    await page.evaluate(async () => {
      const nav = await import('/js/mobile/navController.js');
      nav.pushPage('chat');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await page.waitForTimeout(400);
  }

  /* ── 夹具装配 ─────────────────────────────────────────────────────── */
  const mounted = await page.evaluate(async (fx) => {
    const chatMod = await import('/js/chat.js');
    const { activeView } = await import('/js/chatView.js');
    const out = {};
    // ① 主输入框待发附件（图 / 视频 / pdf）
    activeView.pendingAttachments.length = 0;
    activeView.pendingAttachments.push(
      { type: 'image', mimeType: 'image/png', data: '', name: 'main-shot.png', preview: fx.preview, path: fx.img },
      { type: 'text', mimeType: 'video/mp4', data: '', name: 'main-clip.mp4', path: fx.video },
      { type: 'text', mimeType: 'application/pdf', data: '', name: 'main-notes.pdf' },
    );
    chatMod.renderAttachmentPreview();
    // ② fmComposer 预发送条（图 / 视频 / pdf，真 buildFmComposer）
    const hosts = document.createElement('div');
    hosts.id = 'scn-hosts';
    hosts.style.cssText = 'position:fixed;left:12px;top:62px;z-index:9997;display:flex;flex-direction:column;gap:12px;background:var(--color-surface,#fff);color:var(--color-text,#111);padding:10px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.18);max-width:calc(100vw - 24px);';
    document.body.appendChild(hosts);
    const fmWrap = document.createElement('div');
    fmWrap.id = 'fm-host';
    fmWrap.style.cssText = 'width:360px;max-width:calc(100vw - 44px);';
    hosts.appendChild(fmWrap);
    const { buildFmComposer } = await import('/js/messages/fmComposer.js');
    const comp = buildFmComposer({ canAttach: true, onSend() {}, onFiles() {} });
    fmWrap.appendChild(comp.bar);
    const pngBytes = Uint8Array.from(atob(fx.pngB64), (c) => c.charCodeAt(0));
    comp.queueFiles([
      new File([pngBytes], 'fm-shot.png', { type: 'image/png' }),
      new File([new Uint8Array([1, 2, 3, 4])], 'fm-clip.mp4', { type: 'video/mp4' }),
      new File([new Uint8Array([5, 6, 7])], 'fm-notes.pdf', { type: 'application/pdf' }),
    ]);
    // ③ 引用携带附件组（composerStrip + renderQuoteAttGroup 单一装配点）
    const quoteHost = document.createElement('div');
    quoteHost.id = 'quote-host';
    quoteHost.style.cssText = 'width:360px;max-width:calc(100vw - 44px);';
    hosts.appendChild(quoteHost);
    const { composerStrip, removeQuoteAttachment } = await import('/js/input/quoteAttachmentGroup.js');
    const { makeReference } = await import('/js/refModel.js');
    const strip = composerStrip(quoteHost);
    const ref = makeReference({
      refType: 'chat-message',
      source: { sessionId: 'attclick-session', messageId: 'q-msg-1', senderName: '我' },
      content: {
        excerpt: '看这两件',
        attachments: [
          { type: 'image', name: 'q-shot.png', path: fx.img, preview: fx.preview },
          { type: 'video', name: 'q-clip.mp4', path: fx.video },
          { type: 'file', name: 'q-notes.pdf', path: fx.pdf },
        ],
      },
    });
    window.__quoteRef = ref;
    window.__quoteRemoved = null;
    strip.addQuote(ref, {
      onOpen: () => {},
      onRemoveQuote: () => {},
      onRemoveAttachment: (att, idx) => {
        window.__quoteRemoved = att && att.name;
        removeQuoteAttachment(ref, att, idx);
        const face = quoteHost.querySelector(`.att-quote-att[data-quote-att-index="${idx}"]`);
        if (face) face.remove();
      },
    });
    // ④ 答复附件芯片（askAttachments 真 mount）
    const replyBox = document.createElement('div');
    replyBox.className = 'option-box';
    replyBox.id = 'reply-card';
    replyBox.innerHTML = '<div class="option-btn-row"></div>';
    hosts.appendChild(replyBox);
    const { mountAnswerAttachments } = await import('/js/askAttachments.js');
    window.__replyCtl = mountAnswerAttachments(replyBox, { requestId: 'req-atclick' });
    const filePick = replyBox.querySelector('input[type="file"]');
    const dt = new DataTransfer();
    dt.items.add(new File([pngBytes], 'reply-shot.png', { type: 'image/png' }));
    filePick.files = dt.files;
    filePick.dispatchEvent(new Event('change', { bubbles: true }));
    // ⑤ AskUser 卡附件区（答面腿 llmQuestion:false = 历史作答附件只读行）
    const bubble = document.createElement('div');
    bubble.className = 'row ai';
    activeView.dom.chat.appendChild(bubble);
    chatMod.renderAskUserHistory(
      bubble, [{ question: '附件缩略图可点开' }], 'done', undefined, undefined,
      [{ path: fx.img }, { path: fx.video }, { path: fx.pdf }],
    );
    const askBox = bubble.querySelector('.option-box');
    if (askBox) askBox.dataset.askCase = 'askcard';
    out.askBox = !!askBox;
    return out;
  }, { preview: PREVIEW, pngB64: PNG_B64, img: IMG, video: VIDEO, pdf: PDF });

  const tagFm = await page.evaluate(() => {
    const strip = document.querySelector('#fm-host .fm-att-strip');
    if (!strip) return { ok: false, n: 0 };
    const names = ['fm-image', 'fm-video', 'fm-pdf'];
    [...strip.children].forEach((el, i) => { if (names[i]) el.dataset.scn = names[i]; });
    return { ok: true, n: strip.children.length };
  });
  // 等 AskUser 探针 + 答复附件上传完成
  await page.waitForTimeout(1400);
  const replyReady = await page.waitForSelector('#reply-card .ask-answer-attach-chip .att-thumb', { timeout: 5000 }).then(() => true).catch(() => false);
  readings.mounted = { ...mounted, fm: tagFm, replyReady };

  /* ══ ① 主输入框待发附件条 ═══════════════════════════════════════ */
  await shot(page, combo, 'main-image-before', '#attachment-preview');
  let res = await expectOpen(page, '#attachment-preview [data-att-idx="0"] .att-thumb', mobile, 'image');
  readings.mainImage = res.lb;
  expectLightbox('M1 主输入框图片缩略图点击 → 灯箱图片打开', res, 'image');
  await shot(page, combo, 'main-image-after');
  await closeLb(page);

  await shot(page, combo, 'main-video-before', '#attachment-preview');
  res = await expectOpen(page, '#attachment-preview [data-att-idx="1"]', mobile, 'video');
  readings.mainVideo = res.lb;
  expectLightbox('M2 主输入框视频附件面点击 → 灯箱视频播放层打开', res, 'video');
  await shot(page, combo, 'main-video-after');
  await closeLb(page);

  res = await expectOpen(page, '#attachment-preview [data-att-idx="2"]', mobile, null);
  readings.mainPdf = res.lb;
  expectLightbox('M3 主输入框普通文件图标点击 → 不开任何层（行为不变）', res, null);
  check('M3b 非媒体图标非可点面（无 role=button / is-clickable）', await page.evaluate(() => {
    const el = document.querySelector('#attachment-preview [data-att-idx="2"]');
    return !!el && el.getAttribute('role') !== 'button' && !el.classList.contains('is-clickable');
  }));

  // ✕ 删除（图片）仍可删且不打开灯箱
  const seqBeforeRm = await page.evaluate(() => Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0));
  await activate(page, '#attachment-preview [data-att-idx="0"] .att-remove', mobile);
  await page.waitForTimeout(450);
  const afterRm = await page.evaluate(() => ({
    lbOn: !!document.querySelector('.nf-lightbox.on'),
    seq: Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0),
    remaining: document.querySelectorAll('#attachment-preview .att-thumb').length,
  }));
  readings.mainRemove = { seqBeforeRm, ...afterRm };
  check('M4 输入框附件 ✕ 真删除且不误开灯箱', afterRm.remaining === 0 && afterRm.lbOn === false && afterRm.seq === seqBeforeRm, JSON.stringify(afterRm));

  /* ══ ② 消息窗 composer 预发送条（fmComposer）═══════════════════ */
  await shot(page, combo, 'fm-image-before', '#fm-host');
  res = await expectOpen(page, '#fm-host [data-scn="fm-image"] .att-thumb', mobile, 'image');
  readings.fmImage = res.lb;
  expectLightbox('F1 fmComposer 图片缩略图点击 → 灯箱图片打开', res, 'image');
  await shot(page, combo, 'fm-image-after');
  await closeLb(page);

  await shot(page, combo, 'fm-video-before', '#fm-host');
  res = await expectOpen(page, '#fm-host [data-scn="fm-video"]', mobile, 'video');
  readings.fmVideo = res.lb;
  expectLightbox('F2 fmComposer 视频附件面点击 → 灯箱视频播放层打开', res, 'video');
  await shot(page, combo, 'fm-video-after');
  await closeLb(page);

  res = await expectOpen(page, '#fm-host [data-scn="fm-pdf"]', mobile, null);
  readings.fmPdf = res.lb;
  expectLightbox('F3 fmComposer 普通文件图标点击 → 不开任何层（行为不变）', res, null);
  check('F3b fmComposer 非媒体图标非可点面', await page.evaluate(() => {
    const el = document.querySelector('#fm-host [data-scn="fm-pdf"]');
    return !!el && el.getAttribute('role') !== 'button' && !el.classList.contains('is-clickable');
  }));

  const fmSeqBefore = await page.evaluate(() => Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0));
  await activate(page, '#fm-host [data-scn="fm-image"] .att-remove', mobile);
  await page.waitForTimeout(450);
  const fmAfterRm = await page.evaluate(() => ({
    lbOn: !!document.querySelector('.nf-lightbox.on'),
    seq: Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0),
    remainingThumbs: document.querySelectorAll('#fm-host .att-thumb').length,
    hiddenName: document.querySelector('#fm-host [data-scn="fm-image"]') ? 'still-there' : 'gone',
  }));
  readings.fmRemove = { fmSeqBefore, ...fmAfterRm };
  check('F4 fmComposer 附件 ✕ 真删除且不误开灯箱', fmAfterRm.remainingThumbs === 0 && fmAfterRm.lbOn === false && fmAfterRm.seq === fmSeqBefore, JSON.stringify(fmAfterRm));

  /* ══ ③ 引用携带附件组 ══════════════════════════════════════════ */
  await shot(page, combo, 'quote-image-before', '#quote-host');
  res = await expectOpen(page, '#quote-host .att-quote-att[data-quote-att-name="q-shot.png"] .att-thumb', mobile, 'image');
  readings.quoteImage = res.lb;
  expectLightbox('Q1 引用附件组图片缩略图点击 → 灯箱图片打开', res, 'image');
  await shot(page, combo, 'quote-image-after');
  await closeLb(page);

  await shot(page, combo, 'quote-video-before', '#quote-host');
  res = await expectOpen(page, '#quote-host .att-quote-att[data-quote-att-name="q-clip.mp4"]', mobile, 'video');
  readings.quoteVideo = res.lb;
  expectLightbox('Q2 引用附件组视频附件面点击 → 灯箱视频播放层打开', res, 'video');
  await shot(page, combo, 'quote-video-after');
  await closeLb(page);

  res = await expectOpen(page, '#quote-host .att-quote-att[data-quote-att-name="q-notes.pdf"]', mobile, null);
  readings.quotePdf = res.lb;
  expectLightbox('Q3 引用附件组普通文件点击 → 不开任何层（行为不变）', res, null);
  check('Q3b 引用附件组非媒体图标非可点面', await page.evaluate(() => {
    const el = document.querySelector('#quote-host .att-quote-att[data-quote-att-name="q-notes.pdf"]');
    return !!el && el.getAttribute('role') !== 'button' && !el.classList.contains('is-clickable');
  }));

  const quoteSeqBefore = await page.evaluate(() => Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0));
  await activate(page, '#quote-host .att-quote-att[data-quote-att-name="q-shot.png"] .att-remove', mobile);
  await page.waitForTimeout(450);
  const quoteAfterRm = await page.evaluate(() => ({
    removed: window.__quoteRemoved,
    lbOn: !!document.querySelector('.nf-lightbox.on'),
    seq: Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0),
    attsLeft: window.__quoteRef.content.attachments.map((a) => a.name),
    faceLeft: !!document.querySelector('#quote-host .att-quote-att[data-quote-att-name="q-shot.png"]'),
  }));
  readings.quoteRemove = { quoteSeqBefore, ...quoteAfterRm };
  check('Q4 引用附件组 ✕ 只删该件且不误开灯箱', quoteAfterRm.removed === 'q-shot.png' && quoteAfterRm.faceLeft === false && quoteAfterRm.attsLeft.length === 2 && quoteAfterRm.lbOn === false && quoteAfterRm.seq === quoteSeqBefore, JSON.stringify(quoteAfterRm));

  /* ══ ④ AskUser 卡附件区（答面腿）═══════════════════════════════ */
  const askBoxSel = '.option-box[data-ask-case="askcard"]';
  await page.evaluate((s) => {
    const hosts = document.getElementById('scn-hosts');
    if (hosts) hosts.style.display = 'none';
    const b = document.querySelector(s);
    if (b) b.scrollIntoView({ block: 'center' });
  }, askBoxSel);
  await page.waitForTimeout(200);
  await shot(page, combo, 'askcard-image-before', askBoxSel);
  res = await expectOpen(page, `${askBoxSel} .ask-att-thumb .att-thumb`, mobile, 'image');
  readings.askImage = res.lb;
  expectLightbox('A1 AskUser 卡图片缩略图点击 → 灯箱图片打开（既有链路保持）', res, 'image');
  await shot(page, combo, 'askcard-image-after');
  await closeLb(page);

  await shot(page, combo, 'askcard-video-before', askBoxSel);
  res = await expectOpen(page, `${askBoxSel} .ask-att-file[data-ask-att-path="${VIDEO}"]`, mobile, 'video');
  readings.askVideo = res.lb;
  expectLightbox('A2 AskUser 卡视频附件芯片点击 → 灯箱视频播放层打开', res, 'video');
  await shot(page, combo, 'askcard-video-after');
  await closeLb(page);

  check('A3 AskUser 卡非媒体芯片仍为文件 chip（视觉不变）', await page.evaluate((sel) => {
    const el = document.querySelector(`${sel} .ask-att-file[data-ask-att-path="${'/tmp/attclick-fixture/notes.pdf'}"]`);
    return !!el && el.classList.contains('att-file') && !el.querySelector('.att-thumb');
  }, askBoxSel));

  /* ══ ⑤ AskUser 答复附件芯片（askAttachments）：只开一次 + ✕ 可删 ═ */
  await page.evaluate(() => {
    const hosts = document.getElementById('scn-hosts');
    if (hosts) hosts.style.display = '';
    const askRow = document.querySelector('.option-box[data-ask-case="askcard"]')?.closest('.row');
    if (askRow) askRow.style.display = 'none';
    const b = document.querySelector('#reply-card');
    if (b) b.scrollIntoView({ block: 'center' });
  });
  await page.waitForTimeout(200);
  await shot(page, combo, 'reply-image-before', '#reply-card');
  const replyBefore = await expectOpen(page, '#reply-card .ask-answer-attach-open .att-thumb', mobile, 'image');
  readings.replyImage = replyBefore.lb;
  expectLightbox('R1 答复附件芯片点击 → 灯箱图片打开', replyBefore, 'image');
  check('R2 答复附件芯片点击只开一次（不双开）', replyBefore.lb.seq === replyBefore.seqBefore + 1, JSON.stringify({ before: replyBefore.seqBefore, after: replyBefore.lb.seq }));
  await shot(page, combo, 'reply-image-after');
  await closeLb(page);

  const replySeqRm = await page.evaluate(() => Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0));
  await activate(page, '#reply-card .ask-answer-attach-rm', mobile);
  await page.waitForTimeout(450);
  const replyAfterRm = await page.evaluate(() => ({
    chips: document.querySelectorAll('#reply-card .ask-answer-attach-chip').length,
    lbOn: !!document.querySelector('.nf-lightbox.on'),
    seq: Number(document.querySelector('.nf-lightbox')?.getAttribute('data-nf-open-seq') || 0),
  }));
  readings.replyRemove = { replySeqRm, ...replyAfterRm };
  check('R3 答复附件 ✕ 真删除且不误开灯箱', replyAfterRm.chips === 0 && replyAfterRm.lbOn === false && replyAfterRm.seq === replySeqRm, JSON.stringify(replyAfterRm));

  /* ══ 零页面错误 ════════════════════════════════════════════════ */
  const errs = (readings.pageErrors || []).filter((t) => !/favicon/i.test(t) && !/ResizeObserver loop/i.test(t));
  check('Z1 零页面错误', errs.length === 0, errs.slice(0, 3).join(' | '));

  writeFileSync(join(OUT, `${PHASE}-${combo}.json`), JSON.stringify(readings, null, 2));
  console.log(`[attachment-thumb-click-open] ${combo} ${readings.checks.length - failures.length}/${readings.checks.length} PASS → ${OUT}`);
  if (failures.length) throw new Error(`attachment-thumb-click-open failed [${combo}] (${failures.length}): ${failures.join(' | ')}`);
}

const VIEWPORTS = [
  { tag: '375', width: 375, height: 812, hasTouch: true },
  { tag: '1440', width: 1440, height: 900, hasTouch: false },
];
const THEMES = ['light', 'dark'];

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    const combo = `${vp.tag}-${theme}`;
    test.describe(`附件缩略图点击打开 @${combo}`, () => {
      test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.hasTouch, colorScheme: theme });
      test(`点击打开 / 删除隔离 / 非媒体不变 @${combo}`, async ({ page }) => {
        await runCombo(page, combo, vp.hasTouch);
      });
    });
  }
}
