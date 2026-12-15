// unified-image-viewer-double-tap.spec.mjs — 图像查看统一 + 双击放大/缩小手势
// （图像查看统一手势批 2026-12-15）的验收面。
//
// 覆盖（真 DOM + Playwright 自建路由 + Chromium CDP 真触屏，不碰任何真实实例端口）：
//   · 桌面鼠标左键双击：未放大 → 2.5×（锚 = 双击点）；已放大再双击 → 回适应屏幕居中；
//     右键双击/单击不触发；单击不误关；
//   · 触屏双击（CDP 真触摸）：双击 → 2.5×（锚 = 双击点），再双击 → 回位；
//     单击不误判成双击、不误关；双指不误判（双指点按 / 单击后双指开始作废序列）；
//     拖动不误判；
//   · prefers-reduced-motion：灯箱 transform 过渡关掉（无动画直切到位）；
//   · 统一入口：聊天 markdown 图、聊天附件媒体卡、Canvas markdown 文档图、Ask 用户
//     气泡附图（stopPropagation 阻断面）、Ask 输入条附图、Ask AI 正文图、Ask 旧选项
//     缩略（不触发选项选中）、设置页生图测试缩略、输入队列附件缩略、应用内 iframe
//     的 _nfImagePreview 帧消息 —— 全部打开**同一个** .nf-lightbox 单例节点
//     （DOM 断言：document.querySelectorAll('.nf-lightbox').length === 1 且同一引用）。
//
// Run: node node_modules/@playwright/test/cli.js test tests/unified-image-viewer-double-tap.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web');
const SID = 'uidt-session';

const TALL = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="760"><rect width="480" height="760" fill="#2b6f8f"/><g fill="#ffd166"><circle cx="240" cy="380" r="90"/><rect x="120" y="600" width="240" height="60"/></g><text x="40" y="70" fill="#fff" font-size="34">TALL 480x760</text></svg>');
const WIDE = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="960" height="540" fill="#175b80"/><circle cx="700" cy="180" r="110" fill="#ffd166"/><text x="50" y="80" fill="#fff" font-size="42">WIDE 960x540</text></svg>');
const SMALL = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#7a5fa8"/><circle cx="150" cy="180" r="60" fill="#facb73"/><text x="24" y="60" fill="#fff" font-size="26">SMALL 300x400</text></svg>');
const FIXTURES = { 'tall.png': TALL, 'wide.png': WIDE, 'small.png': SMALL, 'a.png': TALL, 'b.png': WIDE };
const DATA_URL = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#1f6f78"/><circle cx="320" cy="220" r="120" fill="#ffd166"/><path d="M0 400L160 240 320 400 480 280 640 400V480H0Z" fill="#75ba9a"/><text x="40" y="64" fill="#fff" font-size="40">ENTRY 640x480</text></svg>').toString('base64');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function bootApp(page) {
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    window.__nfOpenItems = [];
    window.addEventListener('workspace-open-item', (e) => {
      const d = e && e.detail ? e.detail : null;
      window.__nfOpenItems.push(d ? { id: d.id, absPath: d.absPath, itemType: d.itemType, title: d.title } : null);
    });
  });
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      }
      if (p === '/api/nf-ticket') {
        let body = '{}';
        try {
          const post = route.request().postDataBuffer();
          if (post) {
            const j = JSON.parse(post.toString('utf8'));
            const tickets = {};
            for (const k of Object.keys(j && j.paths ? j.paths : {})) tickets[k] = { t: 'e2e-ticket', exp: Date.now() + 1800000, size: 4096 };
            body = JSON.stringify({ tickets });
          }
        } catch { /* fall through */ }
        return route.fulfill({ status: 200, contentType: 'application/json', body });
      }
      if (p === '/api/nf-file') {
        const name = (url.searchParams.get('path') || '').split('/').pop() || '';
        const bytes = FIXTURES[name];
        if (bytes) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: bytes });
        return route.fulfill({ status: 404, body: 'not found' });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
  });
  await page.goto('http://localhost:1/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 15000 });
  await page.waitForFunction(() => !document.documentElement.classList.contains('nf-boot-gate'), null, { timeout: 15000 });
}

async function openViaPopCard(page, atts) {
  const list = Array.isArray(atts) ? atts : [atts];
  await page.evaluate(async (a) => {
    const { buildUserMediaRow } = await import('/js/popArtifacts.js');
    const row = buildUserMediaRow(a, { ts: Date.now() });
    if (!row) return;
    row.dataset.testid = 'pop-artifact-row';
    document.getElementById('chat')?.appendChild(row);
  }, list);
  await page.evaluate(() => {
    const row = document.querySelector('.row.pop-artifact[data-testid="pop-artifact-row"]');
    const face = row.querySelector('.pop-stack-view') || row.querySelector('.pop-media-flat');
    face.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => {
    const lb = document.querySelector('.nf-lightbox');
    return !!lb && lb.classList.contains('on') && !!lb.querySelector('.nf-lightbox-img.loaded');
  }, null, { timeout: 8000 });
  await page.waitForFunction(() => {
    const lb = document.querySelector('.nf-lightbox');
    if (!lb || !lb.classList.contains('on')) return false;
    const el = lb.querySelector('.nf-lightbox-img');
    if (!el || !el.classList.contains('loaded')) return false;
    const cs = getComputedStyle(el);
    return cs.opacity === '1' && (cs.transform === 'none' || cs.transform === 'matrix(1, 0, 0, 1, 0, 0)');
  }, null, { timeout: 8000 });
}

const VIEW = () => {
  const lb = document.querySelector('.nf-lightbox');
  const el = lb.querySelector('.nf-lightbox-img') || lb.querySelector('.nf-lightbox-av');
  const r = el.getBoundingClientRect();
  const lr = lb.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    on: lb.classList.contains('on'),
    zoom: Number(lb.getAttribute('data-nf-lb-zoom')),
    panX: Number(lb.getAttribute('data-nf-lb-pan-x')),
    panY: Number(lb.getAttribute('data-nf-lb-pan-y')),
    index: Number(lb.getAttribute('data-nf-lb-gal-index')),
    total: Number(lb.getAttribute('data-nf-lb-gal-total')),
    dblAt: lb.getAttribute('data-nf-lb-dbl-at'),
    dblSeq: lb.getAttribute('data-nf-lb-dbl-seq'),
    transitionDuration: cs.transitionDuration,
    transform: cs.transform,
    rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    layout: { w: el.offsetWidth, h: el.offsetHeight },
    center: { x: lr.left + lr.width / 2, y: lr.top + lr.height / 2 },
  };
};

const LOG = () => (window.__nfLightboxGestureLog || []).slice();

async function waitPainted(page, allowClosed = false) {
  await page.waitForFunction((allow) => {
    const lb = document.querySelector('.nf-lightbox');
    if (!lb || !lb.classList.contains('on')) return !!allow;
    const z = Number(lb.getAttribute('data-nf-lb-zoom'));
    const tx = Number(lb.getAttribute('data-nf-lb-pan-x'));
    const ty = Number(lb.getAttribute('data-nf-lb-pan-y'));
    if (!Number.isFinite(z) || !Number.isFinite(tx) || !Number.isFinite(ty)) return false;
    const cands = [lb.querySelector('.nf-lightbox-av'), lb.querySelector('.nf-lightbox-img')]
      .filter(Boolean)
      .filter((el) => { const cs = getComputedStyle(el); return cs.opacity === '1' && el.getBoundingClientRect().width > 0; });
    if (!cands.length) return false;
    return cands.some((el) => {
      const m = getComputedStyle(el).transform;
      let a = 1, b = 0, c = 0, d = 1, e = 0, f = 0;
      if (m && m !== 'none') { const hit = /^matrix\(([^)]+)\)$/.exec(m); if (!hit) return false; [a, b, c, d, e, f] = hit[1].split(',').map(Number); }
      return Math.abs(a - z) < 1e-3 && Math.abs(d - z) < 1e-3 && Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9
          && Math.abs(e - tx) <= 0.5 && Math.abs(f - ty) <= 0.5;
    });
  }, allowClosed, { timeout: 8000 });
}

function anchorError(before, after, pivot) {
  const u = (pivot.x - before.rect.x) / before.rect.w;
  const v = (pivot.y - before.rect.y) / before.rect.h;
  const px = after.rect.x + u * after.rect.w;
  const py = after.rect.y + v * after.rect.h;
  return Math.hypot(px - pivot.x, py - pivot.y);
}

/* ── Chromium CDP 真触屏 ─────────────────────────────────────────────── */
async function touchClient(page) {
  return page.context().newCDPSession(page);
}
async function tapTouch(client, x, y) {
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await sleep(16);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(16);
}
async function doubleTapTouch(client, x, y, gap = 90) {
  await tapTouch(client, x, y);
  await sleep(gap);
  await tapTouch(client, x, y);
}
async function twoFingerTap(client, cx, cy, spread = 60) {
  const pts = [{ x: cx - spread / 2, y: cy, id: 1 }, { x: cx + spread / 2, y: cy, id: 2 }];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts });
  await sleep(24);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(24);
}
async function dragTouch(page, client, x0, y0, x1, y1, steps = 3) {
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 7 }] });
  for (let i = 1; i <= steps; i += 1) {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, id: 7 }],
    });
    await sleep(14);
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await waitPainted(page, true);
}

/* ── 统一入口夹具（页面内一次性挂好所有入口节点） ────────────────────── */
async function mountEntries(page) {
  await page.evaluate((dataUrl) => {
    const stage = document.createElement('div');
    stage.id = 'entry-stage';
    // z-index 350：高于手机层壳（<300），低于灯箱浮层（400）——真实点击坐标能落到入口上
    stage.style.cssText = 'position:fixed;left:0;top:0;z-index:350;display:flex;flex-wrap:wrap;gap:10px;padding:12px;background:#fff;max-width:640px';
    stage.innerHTML = `
      <div class="bubble" style="width:90px"><img id="e-md" class="nf-zoom-img" src="${dataUrl}" alt="md.png" data-nf-md-path="docs/md.png" width="72" height="54"></div>
      <div class="canvas-md-viewer" style="width:90px"><img id="e-canvas-md" class="nf-zoom-img" src="${dataUrl}" alt="canvas.png" data-nf-md-path="docs/canvas.png" width="72" height="54"></div>
      <div class="e-ask-dock" style="display:flex;flex-wrap:wrap;gap:8px;padding:6px;border:1px solid #ccc">
        <div class="row"><div class="ask-msg-imgs"><img id="e-ask-msg1" class="ask-msg-img" src="${dataUrl}" alt="" width="64" height="48"><img id="e-ask-msg2" class="ask-msg-img" src="${dataUrl}" alt="" width="64" height="48"></div></div>
        <div class="ask-media-strip"><div class="ask-media-chip"><img id="e-ask-thumb" class="ask-media-thumb" src="${dataUrl}" alt="ask-photo.png" width="48" height="48"></div></div>
        <div class="ask-row-content"><img id="e-ask-ai" class="nf-zoom-img" src="${dataUrl}" alt="ai.png" width="64" height="48"></div>
      </div>
      <img id="e-cfg" class="cfg-test-thumb" src="${dataUrl}" alt="" width="64" height="48">
      <div class="queue-item-att"><img id="e-queue" class="queue-item-att-thumb" src="${dataUrl}" alt="" width="48" height="48"></div>
    `;
    document.body.appendChild(stage);
    // 复刻 askDialog.js 的 panel click/pointerdown stopPropagation 阻断
    const dock = stage.querySelector('.e-ask-dock');
    dock.addEventListener('click', (e) => e.stopPropagation());
    dock.addEventListener('pointerdown', (e) => e.stopPropagation());
    window.__optionSelected = 0;
  }, DATA_URL);
  // 旧选项缩略（真实构建器）+ 聊天附件媒体卡（真实构建器）
  await page.evaluate(async (dataUrl) => {
    const { buildAskPreviewNode } = await import('/js/askMediaPreview.js');
    const box = document.createElement('div');
    box.className = 'option-box';
    box.id = 'e-option-box';
    box.style.cssText = 'position:fixed;left:8px;top:190px;z-index:350;background:#fff';
    box.addEventListener('click', () => { window.__optionSelected += 1; });
    const face = buildAskPreviewNode({ type: 'image', src: dataUrl });
    box.appendChild(face);
    box.querySelector('img').id = 'e-preview';
    document.body.appendChild(box);

    const { buildUserMediaRow } = await import('/js/popArtifacts.js');
    const row = buildUserMediaRow([{ type: 'image', name: 'pop.png', preview: dataUrl }], { ts: Date.now() });
    row.id = 'e-pop-row';
    row.style.cssText = 'position:fixed;left:160px;top:220px;z-index:350;background:#fff';
    document.body.appendChild(row);
  }, DATA_URL);
  // 应用内 iframe（Card/Canvas HTML 帧消息通道）
  await page.evaluate(() => new Promise((resolve) => {
    const f = document.createElement('iframe');
    f.setAttribute('data-nf-card-id', 'e-card');
    f.style.cssText = 'width:30px;height:24px';
    f.srcdoc = '<!doctype html><body>card</body>';
    f.onload = () => { window.__eFrame = f; resolve(); };
    document.body.appendChild(f);
  }));
}

async function entrySnapshot(page) {
  return page.evaluate(() => {
    const lb = document.querySelector('.nf-lightbox');
    if (lb && !window.__lbEl) window.__lbEl = lb;
    const imgs = lb ? lb.querySelectorAll('.nf-lightbox-img') : [];
    return {
      count: document.querySelectorAll('.nf-lightbox').length,
      on: !!lb && lb.classList.contains('on'),
      gallery: lb ? lb.getAttribute('data-nf-lb-gallery') : null,
      seq: lb ? Number(lb.getAttribute('data-nf-open-seq')) : 0,
      same: !!lb && window.__lbEl === lb,
      index: lb ? Number(lb.getAttribute('data-nf-lb-gal-index')) : -1,
      total: lb ? Number(lb.getAttribute('data-nf-lb-gal-total')) : -1,
      imgCount: imgs.length,
    };
  });
}

async function closeWithEscape(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => {
    const lb = document.querySelector('.nf-lightbox');
    return !lb || !lb.classList.contains('on');
  }, null, { timeout: 5000 });
}

/* ══════════════════ 手机腿（375×812，真触屏仿真） ══════════════════ */

test.describe('mobile unified viewer double-tap', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test('T1: touch double tap zooms to 2.5x at the tap point; double tap again returns to fit', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await openViaPopCard(page, { type: 'image', name: 'tall.png', path: 'docs/tall.png' });
    const client = await touchClient(page);
    const base = await page.evaluate(VIEW);
    const pivot = { x: base.center.x - 70, y: base.center.y - 50 };

    // 第一次单击（窗口内未再点）→ single，档位不变、不关闭
    await tapTouch(client, pivot.x, pivot.y);
    await page.waitForFunction(() => (window.__nfLightboxGestureLog || []).length > 0);
    await waitPainted(page);
    let v = await page.evaluate(VIEW);
    expect(v.zoom).toBe(1);
    expect(v.on).toBe(true);
    let log = await page.evaluate(LOG);
    expect(log[log.length - 1]).toMatchObject({ type: 'tap', verdict: 'single' });

    // 超过双击窗口后再双击：先 single 再 double ⇒ 2.5×（锚 = 双击点）
    await sleep(380);
    await doubleTapTouch(client, pivot.x, pivot.y, 90);
    await waitPainted(page);
    const zoomed = await page.evaluate(VIEW);
    log = await page.evaluate(LOG);
    expect(zoomed.zoom).toBe(2.5);
    expect(zoomed.on).toBe(true);
    expect(zoomed.dblSeq).toBe('1');
    expect(zoomed.dblAt).toBe(`${Math.round(pivot.x - base.center.x)},${Math.round(pivot.y - base.center.y)}`);
    expect(anchorError(base, zoomed, pivot)).toBeLessThan(3);
    const taps1 = log.filter((e) => e.type === 'tap');
    expect(taps1.slice(-2).map((e) => e.verdict)).toEqual(['single', 'double']);
    expect(taps1.slice(-2).every((e) => Number.isFinite(e.t) && Number.isFinite(e.x) && Number.isFinite(e.y))).toBe(true);
    expect(log[log.length - 1]).toMatchObject({ type: 'dbltap', next: 2.5 });

    // 再双击（已放大）⇒ 回适应屏幕居中
    await sleep(380);
    await doubleTapTouch(client, pivot.x, pivot.y, 90);
    await waitPainted(page);
    const restored = await page.evaluate(VIEW);
    log = await page.evaluate(LOG);
    expect(restored.zoom).toBe(1);
    expect(restored.panX).toBe(0);
    expect(restored.panY).toBe(0);
    expect(restored.on).toBe(true);
    expect(restored.dblSeq).toBe('2');
    const taps2 = log.filter((e) => e.type === 'tap');
    expect(taps2.slice(-2).map((e) => e.verdict)).toEqual(['single', 'double']);
    expect(log[log.length - 1]).toMatchObject({ type: 'dbltap', next: 1 });
    expect(errors).toEqual([]);
    await client.detach().catch(() => {});
  });

  test('T2: single taps never zoom or close; tapping the backdrop still closes', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await openViaPopCard(page, { type: 'image', name: 'tall.png', path: 'docs/tall.png' });
    const client = await touchClient(page);
    const base = await page.evaluate(VIEW);
    const pivot = { x: base.center.x - 40, y: base.center.y - 20 };
    for (let i = 0; i < 2; i += 1) {
      await tapTouch(client, pivot.x, pivot.y);
      await sleep(380);
      await waitPainted(page);
      const v = await page.evaluate(VIEW);
      expect(v.zoom).toBe(1);
      expect(v.on).toBe(true);
      expect(v.panX).toBe(0);
      expect(v.panY).toBe(0);
    }
    let log = await page.evaluate(LOG);
    expect(log.filter((e) => e.type === 'tap').every((e) => e.verdict === 'single')).toBe(true);
    expect(log.some((e) => e.type === 'dbltap')).toBe(false);
    // 点图外背景（媒体盒外）→ 仍走原有遮罩点按关闭
    await tapTouch(client, 4, base.center.y);
    await page.waitForFunction(() => {
      const lb = document.querySelector('.nf-lightbox');
      return !lb || !lb.classList.contains('on');
    }, null, { timeout: 5000 });
    log = await page.evaluate(LOG);
    expect(log.some((e) => e.type === 'dbltap')).toBe(false);
    expect(errors).toEqual([]);
    await client.detach().catch(() => {});
  });

  test('T3: two-finger gestures never register as double tap and cancel a pending single tap', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await openViaPopCard(page, { type: 'image', name: 'tall.png', path: 'docs/tall.png' });
    const client = await touchClient(page);
    const base = await page.evaluate(VIEW);
    const cx = base.center.x, cy = base.center.y;

    // 快速两次双指点按（同点、间隔远小于双击窗）→ 必须不判双击
    await twoFingerTap(client, cx, cy);
    await twoFingerTap(client, cx, cy);
    await waitPainted(page, true);
    let v = await page.evaluate(VIEW);
    expect(v.zoom).toBe(1);
    expect(v.on).toBe(true);
    let log = await page.evaluate(LOG);
    expect(log.some((e) => e.type === 'dbltap')).toBe(false);
    expect(log.some((e) => e.type === 'pinch-start')).toBe(true);

    // 单击（待判）→ 窗口内双指开始 ⇒ 作废此前 tap；随后同点再单击仍是 single
    await tapTouch(client, cx, cy);
    await sleep(40);
    await twoFingerTap(client, cx, cy);
    await sleep(40);
    await tapTouch(client, cx, cy);
    await waitPainted(page, true);
    v = await page.evaluate(VIEW);
    expect(v.zoom).toBe(1);
    expect(v.on).toBe(true);
    log = await page.evaluate(LOG);
    expect(log.some((e) => e.type === 'dbltap')).toBe(false);
    const taps = log.filter((e) => e.type === 'tap');
    expect(taps[taps.length - 1].verdict).toBe('single');
    expect(errors).toEqual([]);
    await client.detach().catch(() => {});
  });

  test('T4: a drag clears the tap sequence (drag does not count as a tap)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await openViaPopCard(page, { type: 'image', name: 'tall.png', path: 'docs/tall.png' });
    const client = await touchClient(page);
    const base = await page.evaluate(VIEW);
    const x = base.center.x, y = base.center.y;
    await tapTouch(client, x, y);
    await sleep(30);
    // 拖动越过 DRAG_SLOP(8px) 即定轴并作废双击序列；起手不等待（第一拍已跟手触发定轴）
    await dragTouch(page, client, x, y, x + 16, y + 2, 2);
    await waitPainted(page, true);
    await tapTouch(client, x, y);
    await waitPainted(page, true);
    const v = await page.evaluate(VIEW);
    expect(v.zoom).toBe(1);
    expect(v.on).toBe(true);
    const log = await page.evaluate(LOG);
    expect(log.some((e) => e.type === 'drag-axis')).toBe(true);
    expect(log.some((e) => e.type === 'dbltap')).toBe(false);
    const taps = log.filter((e) => e.type === 'tap');
    expect(taps.every((e) => e.verdict === 'single')).toBe(true);
    expect(errors).toEqual([]);
    await client.detach().catch(() => {});
  });

  test('T5: reduced motion disables the lightbox transform transition (instant zoom)', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await openViaPopCard(page, { type: 'image', name: 'tall.png', path: 'docs/tall.png' });
    const client = await touchClient(page);
    const base = await page.evaluate(VIEW);
    expect(base.transitionDuration).toBe('0s');
    const pivot = { x: base.center.x - 50, y: base.center.y - 40 };
    await doubleTapTouch(client, pivot.x, pivot.y, 80);
    await waitPainted(page);
    const zoomed = await page.evaluate(VIEW);
    expect(zoomed.zoom).toBe(2.5);
    expect(zoomed.transitionDuration).toBe('0s');
    // 无过渡：属性写入后下一帧 computed transform 即终态（matrix 缩放 2.5）
    await page.waitForFunction(() => {
      const el = document.querySelector('.nf-lightbox-img');
      const m = getComputedStyle(el).transform;
      return m === 'none' || /^matrix\(2\.5, 0, 0, 2\.5,/.test(m);
    }, null, { timeout: 1000 });
    expect(errors).toEqual([]);
    await client.detach().catch(() => {});
  });

  test('T6: mobile entries (Ask panel / settings / queue / md) all open the same lightbox singleton', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await mountEntries(page);
    const clicks = ['#e-md', '#e-ask-msg1', '#e-ask-thumb', '#e-ask-ai', '#e-preview', '#e-cfg', '#e-queue'];
    let lastSeq = 0;
    for (const sel of clicks) {
      await page.locator(sel).tap({ force: true });
      await page.waitForFunction(() => {
        const lb = document.querySelector('.nf-lightbox');
        return !!lb && lb.classList.contains('on');
      }, null, { timeout: 6000 });
      await waitPainted(page);
      const s = await entrySnapshot(page);
      expect(s.count, `${sel} singleton`).toBe(1);
      expect(s.same, `${sel} same node`).toBe(true);
      expect(s.gallery, `${sel} gallery mode`).toBe('on');
      expect(s.seq, `${sel} open seq advanced`).toBeGreaterThan(lastSeq);
      lastSeq = s.seq;
      await closeWithEscape(page);
    }
    expect(await page.evaluate(() => window.__optionSelected)).toBe(0);
    expect(errors).toEqual([]);
  });
});

/* ══════════════════ 桌面腿（1280×900） ══════════════════ */

test.describe('desktop unified viewer double-tap', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('D1: left double-click zooms to 2.5x anchored at the point; second double-click restores fit', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await openViaPopCard(page, { type: 'image', name: 'wide.png', path: 'docs/wide.png' });
    const before = await page.evaluate(VIEW);
    const pivot = { x: before.rect.x + 240, y: before.rect.y + 160 };

    // 右键双击不触发（只认鼠标左键）
    await page.mouse.dblclick(pivot.x, pivot.y, { button: 'right' });
    await sleep(80);
    let v = await page.evaluate(VIEW);
    expect(v.zoom).toBe(1);
    expect(v.on).toBe(true);

    // 单击图面：不放大、不关闭
    await page.mouse.click(pivot.x, pivot.y);
    await waitPainted(page);
    v = await page.evaluate(VIEW);
    expect(v.zoom).toBe(1);
    expect(v.on).toBe(true);
    expect(v.dblSeq).toBeNull();

    // 左键双击 → 2.5×，锚 = 双击点
    await page.mouse.dblclick(pivot.x, pivot.y);
    await waitPainted(page);
    const zoomed = await page.evaluate(VIEW);
    expect(zoomed.zoom).toBe(2.5);
    expect(zoomed.on).toBe(true);
    expect(zoomed.dblSeq).toBe('1');
    expect(zoomed.dblAt).toBe(`${Math.round(pivot.x - before.center.x)},${Math.round(pivot.y - before.center.y)}`);
    expect(zoomed.transitionDuration).not.toBe('0s');
    expect(anchorError(before, zoomed, pivot)).toBeLessThan(2);

    // 再双击 → 回适应屏幕居中
    await page.waitForTimeout(700);
    await page.mouse.dblclick(pivot.x, pivot.y);
    await waitPainted(page);
    const restored = await page.evaluate(VIEW);
    expect(restored.zoom).toBe(1);
    expect(restored.panX).toBe(0);
    expect(restored.panY).toBe(0);
    expect(restored.on).toBe(true);
    expect(restored.dblSeq).toBe('2');
    expect(errors).toEqual([]);
  });

  test('D2: reduced motion disables the transform transition and lands instantly', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await openViaPopCard(page, { type: 'image', name: 'small.png', path: 'docs/small.png' });
    const before = await page.evaluate(VIEW);
    expect(before.transitionDuration).toBe('0s');
    const pivot = { x: before.rect.x + 70, y: before.rect.y + 70 };
    await page.mouse.dblclick(pivot.x, pivot.y);
    await waitPainted(page);
    const zoomed = await page.evaluate(VIEW);
    expect(zoomed.zoom).toBe(2.5);
    expect(zoomed.transitionDuration).toBe('0s');
    await page.waitForTimeout(700);
    await page.mouse.dblclick(pivot.x, pivot.y);
    await waitPainted(page);
    const restored = await page.evaluate(VIEW);
    expect(restored.zoom).toBe(1);
    expect(restored.panX).toBe(0);
    expect(restored.panY).toBe(0);
    expect(errors).toEqual([]);
  });

  test('D3: every image entry opens the SAME lightbox singleton (DOM assertion)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await bootApp(page);
    await mountEntries(page);

    let lastSeq = 0;
    const checkOpened = async (label, opts = {}) => {
      await page.waitForFunction(() => {
        const lb = document.querySelector('.nf-lightbox');
        return !!lb && lb.classList.contains('on');
      }, null, { timeout: 6000 });
      await waitPainted(page);
      const s = await entrySnapshot(page);
      expect(s.count, `${label}: singleton overlay`).toBe(1);
      expect(s.same, `${label}: same DOM node`).toBe(true);
      expect(s.gallery, `${label}: gallery mode on`).toBe('on');
      expect(s.imgCount, `${label}: image element`).toBe(1);
      expect(s.seq, `${label}: open seq advanced`).toBeGreaterThan(lastSeq);
      if (opts.total !== undefined) expect(s.total, `${label}: group total`).toBe(opts.total);
      if (opts.index !== undefined) expect(s.index, `${label}: group index`).toBe(opts.index);
      lastSeq = s.seq;
      await closeWithEscape(page);
    };

    // ① 聊天 markdown 气泡图
    await page.locator('#e-md').click();
    await checkOpened('chat markdown', { total: 1, index: 0 });
    // ② 聊天附件媒体卡（Pop 媒体卡）
    await page.locator('#e-pop-row .pop-media-flat').click();
    await checkOpened('chat attachment pop card', { total: 1, index: 0 });
    // ③ Canvas markdown 文档内图片
    await page.locator('#e-canvas-md').click();
    await checkOpened('canvas markdown', { total: 1, index: 0 });
    // ④ Ask 用户气泡附图（面板根 stopPropagation；同组 2 张）
    await page.locator('#e-ask-msg1').click();
    await checkOpened('ask user image 1', { total: 2, index: 0 });
    await page.locator('#e-ask-msg2').click();
    await checkOpened('ask user image 2', { total: 2, index: 1 });
    // ⑤ Ask 输入条附图缩略
    await page.locator('#e-ask-thumb').click();
    await checkOpened('ask composer thumb', { total: 1, index: 0 });
    // ⑥ Ask AI 正文图（面板内 img.nf-zoom-img）
    await page.locator('#e-ask-ai').click();
    await checkOpened('ask ai markdown image', { total: 1, index: 0 });
    // ⑦ Ask 旧选项缩略（不触发选项选中）
    await page.locator('#e-preview').click();
    await checkOpened('ask option preview thumb', { total: 1, index: 0 });
    expect(await page.evaluate(() => window.__optionSelected)).toBe(0);
    // ⑧ 设置页生图测试缩略
    await page.locator('#e-cfg').click();
    await checkOpened('settings imagegen thumb', { total: 1, index: 0 });
    // ⑨ 输入队列附件缩略
    await page.locator('#e-queue').click();
    await checkOpened('queue attachment thumb', { total: 1, index: 0 });
    // ⑩ 应用内 iframe 帧消息 _nfImagePreview
    await page.evaluate((dataUrl) => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { _nfImagePreview: { src: dataUrl, alt: 'frame.png', path: '' } },
        source: window.__eFrame.contentWindow,
        origin: 'http://localhost:1',
      }));
    }, DATA_URL);
    await checkOpened('frame _nfImagePreview', { total: 1, index: 0 });

    expect(errors).toEqual([]);
  });
});
