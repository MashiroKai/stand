#!/usr/bin/env node
// card-external-image-proxy.spec.mjs — 卡片/Markdown 外链图片同源代理验收
// (card-external-image-load batch, 2026-12-21 · 作者报障：Lean 会话健身卡片
// 「A 推 · 第一课」的动作图片全部加载失败，src 直连 wger.de)
//
// 根因（实证）：卡片是 srcdoc iframe，srcdoc **继承父页 CSP**
// (`img-src 'self' data: blob:` — StaticRoutes.scala) ⇒ 直连外域 <img> 在浏览器
// 内就被 CSP 拦截（零网络请求；wger.de 本身 curl 直连 200 正常）。修法 = 外链
// 图片统一走既有同源代理 `/api/link/img?u=`（Link Layer v0.1 单一 URL 构造器
// buildProxiedImageUrl；SSRF 门 / content-type 嗅探 / 正负缓存都在端点侧）。
//
// 被测真实链路（前端零替身，照 md-link-image-render.spec.mjs 同一套替身纪律）：
//   U 单元级（真实 renderMarkdownWithMath）：
//     U1 `![远程图](https://…)` → <img> src = /api/link/img?u=…，
//        data-nf-md-remote="1" + data-nf-md-src=<原 URL>；
//     U2 相对路径 ![x](a.png) 不被改写（本地候选级联管线零变更）；
//     U3 data:/blob: 不被改写；
//     U4 代理失败（415）→ 既有 nf-md-img-fail 明确占位（作者裁定 2026-12-16：
//        标准图片语法走明确占位、不回退链接），状态码回填 data-nf-md-img-status。
//   D 卡片面（真实 cardRegistry srcdoc 渲染 + 真实 WS 卡片帧）：
//     D1 外链 <img> 在 srcdoc 里被改写为代理 URL 并真出图（nw>0）；
//        img.test 主机零直连请求（CSP 病根消除的形状级证明）；
//     D2 <video poster> 与 srcset 同步改写（描述符保留）；
//     D3 代理失败 → 卡内占位（图片未能加载/图片获取失败 + 重试按钮），
//        探因腿把代理判决写进占位（代理取图失败 · HTTP 415 …）；
//     D4 点重试 → 重挂 srcdoc，代理请求带 &retry=1（后端跳过负缓存读）。
//
// 运行：node tests/card-external-image-proxy.spec.mjs
// 可选 env：CARD_EXT_PROXY_SHOTS_DIR=<dir>

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const SHOTS_DIR = process.env.CARD_EXT_PROXY_SHOTS_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name); console.log(`FAIL  ${name}${extra ? '  — ' + extra : ''}`); }
}

/* ── 夹具：480×270 平色 PNG（与 md-link-image-render 同源） ──────────────── */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAeAAAAEOCAIAAADe+FMwAAAFUElEQVR42u3coUskARjG4W90WQQNJqMYDOIkDXLoJm6yGARBEFE4NAuCZZPBLhg3iFwwiCarcRGZZDEoKIhBNPoHKF5Y2HjclXF27nmSLAfnvOCPzz3PZLSZBQDF02cCAIEGQKABBBoAgQYQaAAEGgCBBhBoAAQaQKABEGgABBpAoAEQaACBBkCgAQQaAIEGQKABBBoAgQYQaAAEGgCBBhBoAAQaQKABEGgAgQZAoAEQaACBBkCgAQQaAIEGQKABBBoAgQYoo4oJ6FGP+9N//4fH924sRs9JRpuZFShZjiUbgYYei7YI9DQG11WagQaeiDNMo1AQ3G7rNQINPRAmmUagUaae4ZME/6jCurscwYXNDLnlMYFDSU6Qp3SuKCRZqc0LmhQZ8+FQKPOng7CWxyIV3i7Axc0OC2d0gg0auWpEWjQKc+OQKNQFgCBRpvsgECjStYAgUaPbIJAAyDQOBUtAwKNBtkHgUZ9rAQCDSDQOAyxFQKN4lgMgQZAoHEM2g0EGpWxHgINgEDjALQhAg2AQOP0syQINIBAAyDQ+K7cngg0AAKNc8+qCDQAAg2AQOM7cdsi0AAINIBAAyDQhDdJLQwCDSDQAAg0gEADINAAAg3hBwzsjEADINAAAg2AQAMINAACDYBAAwg0AAININAACDSAQJsAQKABEGgAgabExvdujGBnBBoAgQYQaAAEGkCgARBowg8YWBiBBkCgARBoAIEmvEmKbRFoAIEGQKDxnbhVQaDJ09TUVOeDNE23t7e7r+/u7qZp2vn49PR0eXl5ZWVla2vr7e3NaCDQ5HruVavVp6enz8/PiPj6+np+fq5WqxFxdXV1eXl5dnZ2fn4+MzPTbDbtCQJN3tI0vb29jYi7u7uJiYnOi0dHRzs7O5VKJSLW19cHBgY6EQcEmvzU6/V2ux0R7Xa7Xq93Xnx4eOjGenBwsNVq9ff32woEmly/K6/VatfX1xGRZdnc3Fznxe69fHx8vLa2trCwYEkQaPI2PDycJMnr62tEDA0NdV4cGxu7v7+PiM3NzVar9fLyYigQaL7h9Jufnz84OJidne2+srq6enh4+PHxEREnJyd9XV02BIHmGzQajYuLi0aj0X1laWlpcJycXFxY2NjZGSk86+FQFcy2syswD95fJ82gvMZFzQqYzcEGgCBxjFoMRBoFMdWCDQAAo3D0EoINKiPfRBoNMgyINAAAo1T0SYg0OiRNRBoUCU7INBokwUQaFAoz45Ao1OeGgQatfK8hF/YD/E//3Z/acYFjX55OgQaVEydCW9xEN7ukGZwQaNrngIXNJT1lJZmXNA4pX3O4ILGKS3NCDT0YqalGYGGYpValxFoKFympRmBhmKVWpcRaChQrEUZgYZCJFuOEWgAwn9UARBoAAQaAIEGEGgABBpAoAEQaACBBkCgARBoAIEGQKABBBoAgQZAoAEEGgCBBiif5D2rWQHABQ2AQAMINAACDSDQAAg0AAININAACDSAQAMg0AAINIBAAyDQAAINgEADCDQAAg2AQAMINAACDSDQAAg0AAININAACDSAQAMg0AACDUCRVL7rL/7x0/g5yX7ZoLR8HZX768gFDRDe4gBAoAEEGgCBBhBoAAQaAIEGEGgABBpAoAEQaAAEGkCgARBoAIEGQKABBBoAgQZAoAEEGgCBBhBoAAQaQKABEGgAgQZAoAH4g9/wJmLzuk/+AgAAAABJRU5ErkJggg==',
  'base64'
);

const EXT_HOST = 'img.test';
const EXT_OK = `https://${EXT_HOST}/pic.png`;
const EXT_MISSING = `https://${EXT_HOST}/missing.png`;

/* ── 静态服务 + 应用引导（照 card-tool-revise-in-place.spec.mjs 挂具） ────── */
let ws = null;

async function bootPage(browser, { width = 1280, height = 1000, colorScheme = 'light' } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const externalReqs = [];
  const proxyReqs = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  page.on('request', (req) => {
    const host = new URL(req.url()).host;
    if (host === EXT_HOST) externalReqs.push(req.url());
  });
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/agents/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/favicon.ico*', (r) => r.fulfill({ status: 204, body: '' }));
  // 同源图片代理 /api/link/img?u=：pic/poster → 200 image/png；missing → 415 + X-Nf-Reason
  // （与真实 LinkImgProxyService 的判决形状一致：状态码 + X-Nf-Reason 响应头）。
  await page.route('**/api/link/img**', async (route) => {
    const reqUrl = route.request().url();
    const u = new URL(reqUrl).searchParams.get('u') || '';
    proxyReqs.push({ u, retry: new URL(reqUrl).searchParams.get('retry') || '' });
    if (/\/(?:pic|poster)\.(?:png|jpg)$/.test(u)) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_BYTES });
    }
    return route.fulfill({
      status: 415, contentType: 'text/plain', body: 'disallowed content-type: text/html',
      headers: { 'X-Nf-Reason': 'unsupported-media-type' },
    });
  });
  await page.routeWebSocket(/\/ws/, (s) => {
    ws = s;
    s.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') s.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
    s.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    s.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#activity-bar', { timeout: 15000 });
  await sleep(500);
  return { ctx, page, pageErrors, consoleErrors, externalReqs, proxyReqs };
}

async function emitCard(page, payload, label) {
  const content = '___CARD_HTML___' + JSON.stringify(payload);
  ws.send(JSON.stringify({ type: 'agentStart', agentName: 'Nebula', name: 'Nebula' }));
  ws.send(JSON.stringify({ type: 'textDelta', delta: '卡片渲染', round: 1 }));
  ws.send(JSON.stringify({ type: 'toolStart', label, summary: null, content: '' }));
  ws.send(JSON.stringify({ type: 'toolEnd', label, summary: '外链图片卡 rendered', content, isError: false }));
  ws.send(JSON.stringify({ type: 'done', model: 'm', inputTokens: 1, outputTokens: 1 }));
  await sleep(300);
  await page.waitForSelector('#chat iframe.html-card-iframe[srcdoc]', { timeout: 10000 });
  await page.waitForFunction(() => {
    const f = document.querySelector('#chat iframe.html-card-iframe:last-of-type');
    return f && parseInt(f.style.height || '0', 10) > 60 && f.style.opacity === '1';
  }, { timeout: 10000 });
  await sleep(600);
}

function externalCardHtml(inner) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><h2>外链图片卡</h2>${inner}</body></html>`;
}

function cardPayload(html) {
  return {
    fileRefs: { proxied: 0, failed: 0, omitted: 0, exempt: 0, inlined: 0, deferred: 0 },
    warnings: [], notes: [], rendered: true,
    html, title: '外链图片卡', persist: null, nextStep: '',
  };
}

const browser = await chromium.launch({ headless: true });
let rc = 0;
try {
  /* ── U 单元级（真实 renderMarkdownWithMath：标准图片 token 远端腿） ──────── */
  {
    const { ctx, page, pageErrors } = await bootPage(browser);
    const U = await page.evaluate(async () => {
      const { renderMarkdownWithMath } = await import('/js/utils.js');
      const r = (s) => renderMarkdownWithMath(s, false);
      const remote = r('![远程动作图](https://img.test/pic.png)');
      const local = r('![本地动作图](same-dir.png)');
      const dataUri = r('![数据图](data:image/png;base64,iVBORw0KGgo=)');
      const blobUri = r('![Blob图](blob:https://x/y)');
      const pick = (html) => {
        const d = new DOMParser().parseFromString(html, 'text/html');
        const img = d.querySelector('img');
        if (!img) return null;
        return {
          src: img.getAttribute('src') || '',
          cls: img.className,
          remoteFlag: img.getAttribute('data-nf-md-remote') || '',
          mdSrc: img.getAttribute('data-nf-md-src') || '',
          alt: img.getAttribute('alt') || '',
        };
      };
      return { remote: pick(remote), local: pick(local), dataUri: pick(dataUri), blobUri: pick(blobUri) };
    });
    ok('U1 remote image token → proxied src', !!U.remote && U.remote.src.startsWith('/api/link/img?u=') &&
      U.remote.src.includes(encodeURIComponent(EXT_OK)), JSON.stringify(U.remote));
    ok('U1 token keeps data-nf-md-remote + data-nf-md-src (original URL)',
      !!U.remote && U.remote.remoteFlag === '1' && U.remote.mdSrc === EXT_OK, JSON.stringify(U.remote));
    ok('U1 remote token img keeps nf-zoom-img class + alt',
      !!U.remote && /\bnf-zoom-img\b/.test(U.remote.cls) && U.remote.alt === '远程动作图', JSON.stringify(U.remote));
    ok('U2 relative image token untouched (local candidate pipeline intact)',
      !!U.local && U.local.src === 'same-dir.png' && U.local.remoteFlag === '', JSON.stringify(U.local));
    ok('U3 data: URI untouched', !!U.dataUri && U.dataUri.src.startsWith('data:image/png') && U.dataUri.remoteFlag === '', JSON.stringify(U.dataUri));
    // blob: — 本腿不代理（非 http(s) ⇒ null ⇒ 默认渲染器）；裸 blob: src 会被既有
    // sanitize 摘掉（先在行为，与本批无关）——只断言「没被改写成代理 URL」。
    ok('U3 blob: URI not proxied (sanitize may strip the src itself)',
      !!U.blobUri && !U.blobUri.src.startsWith('/api/link/img') && U.blobUri.remoteFlag === '', JSON.stringify(U.blobUri));

    // U4: 代理失败 → 既有 nf-md-img-fail 明确占位 + 状态码回填（415）
    await page.evaluate(async () => {
      const { renderMarkdownWithMath } = await import('/js/utils.js');
      const host = document.createElement('div');
      host.id = 'nf-ext-proxy-u4';
      document.body.appendChild(host);
      host.innerHTML = renderMarkdownWithMath('![坏远程图](https://img.test/missing.png)', false);
    });
    await page.waitForSelector('#nf-ext-proxy-u4 .nf-md-img-fail', { timeout: 8000 });
    await page
      .waitForSelector('#nf-ext-proxy-u4 .nf-md-img-fail[data-nf-md-img-status="415"]', { timeout: 8000 })
      .then(() => ok('U4 proxy 415 → nf-md-img-fail placeholder with status 415', true))
      .catch(() => ok('U4 proxy 415 → nf-md-img-fail placeholder with status 415', false, 'status probe did not fill 415'));
    ok('U4 no page errors', pageErrors.length === 0, pageErrors.join(' | '));
    if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, 'u4-md-token-fail-placeholder.png'), fullPage: false });
    await ctx.close();
  }

  /* ── D 卡片面（真实 cardRegistry srcdoc 渲染） ──────────────────────────── */
  {
    const { ctx, page, pageErrors, externalReqs, proxyReqs } = await bootPage(browser);

    // D1+D2: external img / poster / srcset all rewritten in the srcdoc; img loads
    await emitCard(page, cardPayload(externalCardHtml(
      `<img class="shot" src="${EXT_OK}" alt="动作示意">` +
      `<video poster="https://img.test/poster.jpg" controls preload="none"></video>` +
      `<img class="sset" srcset="${EXT_OK} 1x, https://img.test/pic2.png 2x" src="${EXT_OK}" alt="srcset">`
    )), `Card\n  (ext-proxy-ok-${Date.now()})`);
    const d12 = await page.evaluate(() => {
      const frame = document.querySelector('#chat iframe.html-card-iframe:last-of-type');
      const doc = frame?.contentDocument;
      if (!doc) return { err: 'no frame doc' };
      const img = doc.querySelector('img.shot');
      const vid = doc.querySelector('video');
      const sset = doc.querySelector('img.sset');
      return {
        srcdoc: frame.getAttribute('srcdoc') || '',
        imgSrc: img?.getAttribute('src') || '',
        imgLoaded: !!img && img.complete && img.naturalWidth > 0,
        poster: vid?.getAttribute('poster') || '',
        srcset: sset?.getAttribute('srcset') || '',
      };
    });
    ok('D1 card img src rewritten to same-origin proxy',
      d12.imgSrc.startsWith('/api/link/img?u=') && d12.imgSrc.includes(encodeURIComponent(EXT_OK)), JSON.stringify(d12));
    ok('D1 proxied card image actually loads (naturalWidth>0)', d12.imgLoaded === true, JSON.stringify(d12));
    ok('D1 zero direct requests to img.test (CSP-disease shape eliminated at source)',
      externalReqs.length === 0, JSON.stringify(externalReqs));
    ok('D2 video poster rewritten', d12.poster.startsWith('/api/link/img?u=') &&
      d12.poster.includes(encodeURIComponent('https://img.test/poster.jpg')), d12.poster);
    ok('D2 srcset rewritten with descriptors kept',
      /\/api\/link\/img\?u=[^,]+ 1x, ?\/api\/link\/img\?u=[^,]+ 2x/.test(d12.srcset) &&
      d12.srcset.includes(encodeURIComponent('https://img.test/pic2.png')), d12.srcset);
    ok('D2 initial mount carries NO retry param (cache-friendly first fetch)',
      !/[?&]retry=\d/.test(d12.srcdoc), '');

    // D3+D4: broken proxy → placeholder + readable reason + retry with &retry=1
    await emitCard(page, cardPayload(externalCardHtml(
      `<img class="bad" src="${EXT_MISSING}" alt="坏图">`
    )), `Card\n  (ext-proxy-bad-${Date.now()})`);
    // 最后一枚卡片 iframe = 刚发的坏图卡（:last-of-type 是 per-parent 伪类，
    // 每张卡各在自己父节点里都成立 ⇒ page.$ 永远拿第一枚 —— 必须取全列表末位）。
    const allCardFrames = await page.$$('#chat iframe.html-card-iframe');
    const badFrameEl = allCardFrames.length ? allCardFrames[allCardFrames.length - 1] : null;
    const badFrame = badFrameEl ? await badFrameEl.contentFrame() : null;
    let d3 = { err: 'frame not found' };
    if (badFrame) {
      await badFrame.waitForSelector('[data-nf-load-error]', { timeout: 8000 }).catch(() => {});
      d3 = await badFrame.evaluate(() => {
        const box = document.querySelector('[data-nf-load-error]');
        return {
          present: !!box,
          head: box?.querySelector('div')?.textContent || '',
          why: box?.children[1]?.textContent || '',
          hasRetry: !!box?.querySelector('button'),
          srcShown: box?.querySelector('code')?.textContent || '',
        };
      });
    }
    ok('D3 broken proxied image → card placeholder box', !!d3.present, JSON.stringify(d3));
    ok('D3 placeholder names the failure (图片未能加载 + 失败原因行)',
      /图片未能加载/.test(d3.head || '') && /图片获取失败|代理取图失败/.test(d3.why || ''), JSON.stringify(d3));
    ok('D3 placeholder head carries the ORIGINAL image filename (from the u param)',
      /图片未能加载 · missing\.png$/.test(d3.head || ''), JSON.stringify(d3.head));
    ok('D3 placeholder code line shows the effective proxied src (original URL embedded)',
      (d3.srcShown || '').includes('/api/link/img?u=') &&
      (d3.srcShown || '').includes(encodeURIComponent(EXT_MISSING)), JSON.stringify(d3.srcShown));
    ok('D3 retry button present', d3.hasRetry === true, JSON.stringify(d3.hasRetry));
    // 探因腿：代理 415 + X-Nf-Reason → 占位原因升级为「代理取图失败 · HTTP 415（unsupported-media-type）」
    await badFrame?.waitForFunction(() =>
      /代理取图失败/.test((document.querySelector('[data-nf-load-error]')?.children[1]?.textContent) || ''), { timeout: 8000 }
    ).then(() => ok('D3 probe leg surfaces proxy verdict (代理取图失败 · HTTP 415 …)', true))
      .catch(() => ok('D3 probe leg surfaces proxy verdict (代理取图失败 · HTTP 415 …)', false, 'probe text never appeared'));
    if (SHOTS_DIR && badFrameEl) {
      await badFrameEl.screenshot({ path: join(SHOTS_DIR, 'd3-card-proxy-fail-placeholder.png') }).catch(() => {});
    }
    // D4: retry → remount → proxied URL carries &retry=1
    const retryBtn = await badFrame?.$('[data-nf-load-error] button');
    if (retryBtn) await retryBtn.click();
    let retried = false;
    for (let i = 0; i < 40 && !retried; i++) {
      await sleep(250);
      retried = proxyReqs.some((q) => q.retry === '1');
    }
    ok('D4 retry remount re-requests proxy with &retry=1 (negative-cache bypass)', retried,
      JSON.stringify(proxyReqs.map((q) => ({ u: q.u.slice(0, 60), retry: q.retry }))));
    ok('D4 retry keeps external requests at zero (still same-origin proxied)', externalReqs.length === 0, JSON.stringify(externalReqs));
    ok('D4 no page errors', pageErrors.length === 0, pageErrors.join(' | '));
    await ctx.close();
  }
} catch (e) {
  fail++;
  failures.push('harness: ' + String(e && e.message || e));
  console.log('HARNESS ERROR', e);
} finally {
  await browser.close();
  server.close();
}

console.log(`\n${pass} passed, ${fail} failed${failures.length ? ' — ' + failures.join('; ') : ''}`);
rc = fail ? 1 : 0;
process.exit(rc);
