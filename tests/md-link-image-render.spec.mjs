#!/usr/bin/env node
// md-link-image-render.spec.mjs — 链接形式图片渲染验收（md-link-image 批，2026-12-16）
//
// 作者原话（2026-12-16 10:22）：「关于我们 Markdown 图文并茂的设计，我看 ChatGPT
// 好像支持以链接形式放图片并进行渲染，我希望我们也能支持这个功能」。
//
// 被测真实链路（前端零替身，照 md-image-in-doc.spec.mjs 同一套替身纪律）：
//   renderMarkdownWithMath → marked link token → mdLinkImages.renderImageLinkMarkup
//   → sanitizeMarkdownHtml →（远端）同源图片代理 /api/link/img?u=（CSP/SSRF/
//   content-type 嗅探/缓存都在端点侧；测试里由 page.route 代答）；本地/相对路径
//   → Canvas 文档候选表 + 铸票 + 账本（既有图片管线）；失败 → 回退普通 <a>。
//
// 判据：
//   U 单元级（renderMarkdownWithMath / mdRender）：
//     U1 `[说明](https://…/x.png)` → <img class="nf-zoom-img nf-md-link-img">，
//        src = 同源代理 /api/link/img?u=…，alt/data-nf-link-href 就位；
//     U2 裸图片 URL（GFM 自动链接）同样出图，label = URL ⇒ alt 留空（不重复 URL 图注）；
//     U3 `[x](img.png)` 相对图片链接 → <img src="img.png">（进既有图片管线）；
//     U4 普通链接（无图片后缀 / .png.html / query 里的 .png）不渲染成图；
//     U5 javascript:/data: 链接与 `../x.png` 遍历路径不渲染成图；
//     U6 流式帧（stream:true）链接图被吞掉（零出图），定稿帧出图；
//     U7 safe 档（security:'external' 外部消息）不自动取图（保持链接）。
//   D 文档面（Canvas markdown viewer，真实 app boot）：
//     D1 `[本地链接图](same-dir.png)` → 真出图（nw>0）+ .nf-zoom-img；
//     D2 `[远程链接图](https://img.test/pic.png)` → 经代理真出图；
//     D3 `[带标题远程图](… "远程标题")` → title 保留；裸 URL 出图 alt 为空；
//     D4 普通链接不渲染成图（linkLayer 卡片/普通链接仍在）；
//     D5 坏远端链接（代理 415）→ 回退普通 <a>（href = 原 URL，文本 = 原 label），
//        不落 nf-md-img-fail；
//     D6 坏本地链接（文件不存在）→ 回退普通 <a>（href = 原相对路径）；
//     D7 不直连外域（img.test 零请求）、零 HEAD、每次代理 src 一致（不重复下载）。
//   M 手机端文档面（390×844）：
//     M1 文档链接图不超视口宽、无横向溢出；M2 点图可开大图（lightbox）。
//   （真实主会话聊天消息流里的链接图验收见 md-link-image-chat-face.spec.mjs——
//    上一版这里在 document.body 上临时挂 .row>.bubble 的假「聊天面」已删除。）
//
// 运行：node tests/md-link-image-render.spec.mjs
// 可选 env：SHOTS_DIR=<dir>

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { installTicketMock, ticketGuard } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const WEB_DIR = resolve(ROOT, 'src/main/resources/web');
const SHOTS_DIR = process.env.SHOTS_DIR || join(ROOT, '.nebflow', 'evidence', '20261216_md-link-image-render', 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ─────────────── 夹具：真 vault + 真 PNG（480×270 平色图，base64 内嵌） ───────── */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAeAAAAEOCAIAAADe+FMwAAAFUElEQVR42u3coUskARjG4W90WQQNJqMYDOIkDXLoLm6yGARBEFE4NAuCZZPBLhg3iFwwiCarcRGZZDEoKIhBNPoHKF5Y2HjclXF27nmSLAfnvOCPzz3PZLSZBQDF02cCAIEGQKABBBoAgQYQaAAEGgCBBhBoAAQaQKABEGgABBpAoAEQaACBBkCgAQQaAIEGQKABBBoAgQYQaAAEGgCBBhBoAAQaQKABEGgAgQZAoAEQaACBBkCgAQQaAIEGQKABBBoAgQYoo4oJ6FGP+9N//4fH924sRs9JRpuZFShZjiUbgYYei7JYI9DQG11WagQaeiDNMo1AQ3G7rNQINPRAmmUagUaae4ZME/6jCurscwYXNDLnlMYFDSU6Qp3SuKCRZqc0LmhQZ8+FQKPOng7CWxyIV3i7Axc0OC2d0gg0auWpEWjQKc+OQKNQFgCBRpvsgECjStYAgUaPbIJAAyDQOBUtAwKNBtkHgUZ9rAQCDSDQOAyxFQKN4lgMgQZAoHEM2g0EGpWxHgINgEDjALQhAg2AQOP0syQINIBAAyDQ+K7cngg0AAKNc8+qCDQAAg2AQOM7cdsi0AAINIBAAyDQhDdJLQwCDSDQAAg0gEADINAAAg3hBwzsjEADINAAAg2AQAMINAACDYBAAwg0AAININAACDSAQJsAQKABEGgAgabExvdujGBnBBoAgQYQaAAEGkCgARBowg8YWBiBBkCgARBoAIEmvEmKbRFoAIEGQKDxnbhVQaDJ09TUVOeDNE23t7e7r+/u7qZp2vn49PR0eXl5ZWVla2vr7e3NaCDQ5HruVavVp6enz8/PiPj6+np+fq5WqxFxdXV1eXl5dnZ2fn4+MzPTbDbtCQJN3tI0vb29jYi7u7uJiYnOi0dHRzs7O5VKJSLW19cHBgY6EQcEmvzU6/V2ux0R7Xa7Xq93Xnx4eOjGenBwsNVq9ff32woEmly/K6/VatfX1xGRZdnc3Fznxe69fHx8vLa2trCwYEkQaPI2PDycJMnr62tEDA0NdV4cGxu7v7+PiM3NzVar9fLyYigQaL7h9Jufnz84OJidne2+srq6enh4+PHxEREnJyd9fX02BIHmGzQajYuLi0aj0X1laWlpcnJycXFxY2NjZGSk86+FQFcy2syswD953J82gvMZFzQqYzcEGgCBxjFoMRBoFMdWCDQAAo3D0EoINKiPfRBoNMgyINAAAo1T0SYg0OiRNRBoUCU7INBokwUQaFAoz45Ao1OeGgQatfK8hF/YD/E//3Z/acYFjX55OgQaVEydCW9xEN7ukGZwQaNrngIXNJT1lJZmXNA4pX3O4ILGKS3NCDT0YqalGYGGYpValxFoKFympRmBhmKVWpcRaChQrEUZgYZCJFuOEWgAwn9UARBoAAQaAIEGEGgABBpAoAEQaACBBkCgARBoAIEGQKABBBoAgQZAoAEEGgCBBiif5D2rWQHABQ2AQAMINAACDSDQAAg0AAININAACDSAQAMg0AAINIBAAyDQAAINgEADCDQAAg2AQAMINAACDSDQAAg0AAININAACDSAQAMg0AACDUCRVL7rL/7x0/g5yX7ZoLR8HZX768gFDRDe4gBAoAEEGgCBBhBoAAQaAIEGEGgABBpAoAEQaAAEGkCgARBoAIEGQKABBBoAgQZAoAEEGgCBBhBoAAQaAIEGEGgABBpAoAEQaACBBkCgARBoAIEGQKABBBoAgQZAoAEEGgCBBhBoAHKTvGc1KwC4oAEQaACBBkCgAQQaAIEGQKABBBoAgQYQaAAEGgCBBhBoAAQaQKABEGgAgQZAoAH4g9/wJmLzuk/+AgAAAABJRU5ErkJggg==',
  'base64'
);

const FIX = join(tmpdir(), `qa-mdlinkimg-${process.pid}`);
const VAULT = join(FIX, 'projects', 'qa', '.stand', 'docs');
const MD_PATH = join(VAULT, 'link-images.md');
mkdirSync(VAULT, { recursive: true });
writeFileSync(join(VAULT, 'same-dir.png'), PNG_BYTES);

const MD_CONTENT = [
  '# 链接形式图片验收（ChatGPT 式链接图）',
  '',
  '## 标准图片语法（零回归）',
  '',
  '![标准本地图](same-dir.png)',
  '',
  '## 链接形式图片（应渲染成图）',
  '',
  '[本地链接图](same-dir.png)',
  '',
  '[远程链接图](https://img.test/pic.png)',
  '',
  '[带标题远程图](https://img.test/pic.png "远程标题")',
  '',
  '裸图片 URL：',
  '',
  'https://img.test/bare.png',
  '',
  '## 普通链接（不得渲染成图）',
  '',
  '[普通页面链接](https://example.com/article)',
  '',
  '[非图片后缀](https://example.com/page.png.html)',
  '',
  '## 坏图链接（必须回退普通链接）',
  '',
  '[坏远端图](https://img.test/missing.png)',
  '',
  '[坏本地图](notfound-link.png)',
  '',
].join('\n');
writeFileSync(MD_PATH, MD_CONTENT);

/* ─────────────── 静态服务（真 web/ 树；端口 0 自动分配） ─────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
};
const webServer = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => webServer.listen(0, '127.0.0.1', r));
const PORT = webServer.address().port;
const BASE = `http://127.0.0.1:${PORT}`;
const VIEWPORT = { width: 1280, height: 900 };

/* ─────────────── 应用引导 ─────────────── */
const EXT_ITEM = { md: 'markdown', markdown: 'markdown', json: 'json' };
const nfReqs = [];
const proxyReqs = [];
const allReqs = [];

async function boot(browser, contextOptions = { viewport: VIEWPORT }) {
  const ctx = await browser.newContext(contextOptions);
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(String(m.text()).slice(0, 300)); });
  page.on('request', (req) => allReqs.push({ url: req.url(), method: req.method(), host: new URL(req.url()).host }));
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/agents/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/wiki/graph**', (r) => r.fulfill({
    json: { projects: [{ name: 'qa', vault: VAULT, docsDir: VAULT }], nodes: [], edges: [] },
  }));
  await installTicketMock(page);
  // 同源图片代理 /api/link/img?u=：pic/bare 由 200 image/png 代答，其余 415（非 image
  // content-type —— 与真实 LinkImgProxyService 的 isAllowedImageContentType 口径一致）。
  await page.route('**/api/link/img**', async (route) => {
    const u = new URL(route.request().url()).searchParams.get('u') || '';
    proxyReqs.push({ u, method: route.request().method() });
    if (/\/(?:pic|bare)\.png$/.test(u)) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_BYTES });
    }
    return route.fulfill({ status: 415, contentType: 'text/plain', body: 'disallowed content-type: text/html' });
  });
  await page.route('**/api/nf-file**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.searchParams.get('path') || '';
    nfReqs.push({ path: p, hasTicket: url.searchParams.has('ticket'), hasToken: url.searchParams.has('token') });
    if (await ticketGuard(route)) return;
    let body = null;
    try { body = readFileSync(p); } catch { body = null; }
    if (!body) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    return route.fulfill({ status: 200, contentType: 'image/png', body });
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') {
        return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
      if (m.type !== 'pop.readFile') return;
      const rawPath = String(m.path || '');
      try {
        const buf = readFileSync(rawPath);
        const ext = (rawPath.split('.').pop() || '').toLowerCase();
        const itemType = ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'gif' || ext === 'webp' || ext === 'svg' ? 'image' : EXT_ITEM[ext] || 'code';
        ws.send(JSON.stringify({
          type: 'fileContent', path: rawPath, absPath: rawPath, itemType,
          fileName: rawPath.split('/').pop(), size: buf.length, content: itemType === 'image' ? '' : buf.toString('utf8'),
        }));
      } catch (e) {
        ws.send(JSON.stringify({ type: 'fileContent', error: String((e && e.message) || e), path: rawPath, absPath: rawPath }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#activity-bar', { timeout: 20000, state: 'attached' });
  await page.evaluate(() => {
    document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove());
    document.documentElement.classList.remove('ui-init');
  });
  await sleep(500);
  return { ctx, page, pageErrors, consoleErrors };
}

async function openMdTab(page, { absPath, content, title }) {
  await page.evaluate(({ absPath, content, title }) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: { id: 'file:' + absPath, itemType: 'markdown', title, content, absPath, pinned: true },
    }));
  }, { absPath, content, title });
  await page.waitForSelector('.canvas-tab-pane.active .canvas-md-scroll');
  await sleep(1200);
}

/** 截图前隐藏 mock API 缺失导致的页签存档失败胶囊（与本功能无关的夹具噪声）。 */
async function cleanShot(page) {
  await page.evaluate(() => {
    const el = document.getElementById('canvas-persist-alert');
    if (el) el.style.setProperty('display', 'none', 'important');
  });
  await sleep(100);
}

/* ─────────────── 断言 ─────────────── */
let failed = 0;
function ok(cond, label, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);
  if (!cond) failed++;
}

mkdirSync(SHOTS_DIR, { recursive: true });
const browser = await chromium.launch();
try {
  const { page, pageErrors, consoleErrors } = await boot(browser);

  /* ── U 单元级（真实 renderMarkdownWithMath） ── */
  const U = await page.evaluate(async () => {
    const { renderMarkdownWithMath } = await import('/js/utils.js');
    const { renderMarkdown } = await import('/js/mdRender.js');
    const state = (await import('/js/state.js')).default;
    const r = (s, opts) => renderMarkdownWithMath(s, false, opts);
    const prevCfg = state.parsedConfig;
    state.parsedConfig = { features: { chatMarkdownImages: false } };
    const flagOff = r('[说明](https://example.com/x.png)');
    state.parsedConfig = prevCfg;
    return {
      flagOff,
      mdLink: r('[说明](https://example.com/pics/x.png)'),
      bare: r('https://example.com/pics/x.png'),
      rel: r('[x](img.png)'),
      titled: r('[x](assets/a.png "标题")'),
      boldLabel: r('[**粗体说明**](https://example.com/x.png)'),
      normalLink: r('[文档](https://example.com/page)'),
      htmlExt: r('[html](https://example.com/page.png.html)'),
      queryPng: r('[query](https://example.com/a?file=x.png)'),
      js: r('[js](javascript:alert(1).png)'),
      data: r('[data](data:image/png;base64,AAA.png)'),
      trav: r('[trav](../x.png)'),
      safe: renderMarkdown('[说明](https://example.com/x.png)', { security: 'external', parseVoice: false }),
      stream: r('[说明](https://example.com/x.png)', { stream: true, cache: false }),
      final: r('[说明](https://example.com/x.png)', { stream: false, cache: false }),
    };
  });
  const hasImg = (h) => /<img\b[^>]*class="[^"]*nf-md-link-img/.test(h || '');
  ok(hasImg(U.mdLink)
    && U.mdLink.includes('src="/api/link/img?u=https%3A%2F%2Fexample.com%2Fpics%2Fx.png"')
    && U.mdLink.includes('alt="说明"')
    && U.mdLink.includes('data-nf-link-href="https://example.com/pics/x.png"'),
    'U1 [说明](https://…/x.png) → 链接图 <img>（同源代理 src / alt / data-nf-link-href）', U.mdLink.slice(0, 220));
  ok(hasImg(U.bare) && U.bare.includes('alt=""') && U.bare.includes('data-nf-link-text="https://example.com/pics/x.png"'),
    'U2 裸图片 URL → 链接图，alt 留空（不把 URL 当图注）', U.bare.slice(0, 220));
  ok(hasImg(U.rel) && U.rel.includes('src="img.png"') && U.rel.includes('alt="x"'),
    'U3 [x](img.png) 相对链接图 → <img src="img.png">', U.rel.slice(0, 200));
  ok(hasImg(U.titled) && U.titled.includes('title="标题"') && U.titled.includes('data-nf-link-title="标题"'),
    'U3b [x](assets/a.png "标题") → title 保留', U.titled.slice(0, 220));
  ok(hasImg(U.boldLabel) && U.boldLabel.includes('alt="粗体说明"'),
    'U3c [**粗体说明**](…) → alt 取纯文本（去标签）', U.boldLabel.slice(0, 200));
  ok(!hasImg(U.normalLink), 'U4 普通链接不渲染成图', U.normalLink.slice(0, 120));
  ok(!hasImg(U.htmlExt), 'U4b .png.html 非图片后缀不渲染成图');
  ok(!hasImg(U.queryPng), 'U4c query 里的 .png 不当作图片后缀');
  ok(!hasImg(U.js) && !hasImg(U.data), 'U5 javascript:/data: 链接不渲染成图');
  ok(!hasImg(U.trav), 'U5b ../x.png 遍历路径不渲染成图');
  ok(!hasImg(U.safe), 'U7 safe 档（外部消息）不自动取图', U.safe.slice(0, 140));
  ok(!hasImg(U.stream) && hasImg(U.final), 'U6 流式帧吞掉链接图、定稿帧出图', `stream=${U.stream.slice(0, 60)} final=${U.final.slice(0, 60)}`);
  ok(!hasImg(U.flagOff), 'U8 features.chatMarkdownImages:false 整块关闭链接图渲染（守住开关）', U.flagOff.slice(0, 120));

  /* ── D 文档面（Canvas markdown viewer） ── */
  await openMdTab(page, { absPath: MD_PATH, content: MD_CONTENT, title: 'link-images.md' });
  await sleep(2000);
  const V = '.canvas-tab-pane.active .canvas-md-viewer';
  const D = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return null;
    const pickImg = (im) => {
      const r = im.getBoundingClientRect();
      return {
        alt: im.getAttribute('alt') || '', title: im.getAttribute('title') || '',
        src: String(im.currentSrc || im.src || '').slice(0, 220),
        nw: im.naturalWidth || 0, nh: im.naturalHeight || 0,
        w: Math.round(r.width), h: Math.round(r.height),
        visible: r.width > 0 && r.height > 0,
        zoomable: im.classList.contains('nf-zoom-img'),
        linkImg: im.classList.contains('nf-md-link-img'),
        path: im.dataset.nfMdPath || '',
      };
    };
    return {
      imgs: [...root.querySelectorAll('img')].map(pickImg),
      fails: [...root.querySelectorAll('[data-nf-md-img-fail]')].length,
      fallbacks: [...root.querySelectorAll('a.nf-md-link-img-fallback')].map((a) => ({
        href: a.getAttribute('href') || '', text: (a.textContent || '').trim(),
        target: a.getAttribute('target') || '', rel: a.getAttribute('rel') || '',
      })),
      cards: root.querySelectorAll('.nf-link-card, .nf-link-chip').length,
      contentWidth: Math.round(root.getBoundingClientRect().width),
    };
  }, V);
  const imgByAlt = (alt) => (D && D.imgs.find((i) => i.alt === alt)) || null;
  ok(!!D && D.imgs.some((i) => i.alt === '标准本地图' && i.nw > 0 && i.zoomable), 'D0 标准图片语法零回归（![](…) 仍出图）', JSON.stringify(imgByAlt('标准本地图')));
  const dLocal = imgByAlt('本地链接图');
  ok(!!dLocal && dLocal.nw > 0 && dLocal.visible && dLocal.zoomable && dLocal.linkImg && dLocal.path.endsWith('same-dir.png'),
    'D1 [本地链接图](same-dir.png) → 真出图（既有候选/铸票/账本腿）+ .nf-zoom-img', JSON.stringify(dLocal));
  const dRemote = imgByAlt('远程链接图');
  ok(!!dRemote && dRemote.nw > 0 && dRemote.visible && dRemote.zoomable && dRemote.src.includes('/api/link/img?u=https%3A%2F%2Fimg.test%2Fpic.png'),
    'D2 [远程链接图](https://img.test/pic.png) → 经同源代理真出图', JSON.stringify(dRemote));
  const dTitled = imgByAlt('带标题远程图');
  ok(!!dTitled && dTitled.nw > 0 && dTitled.title === '远程标题', 'D3 标题保留', JSON.stringify(dTitled));
  const dBare = D ? D.imgs.find((i) => i.alt === '' && i.src.includes('/api/link/img?u=https%3A%2F%2Fimg.test%2Fbare.png')) : null;
  ok(!!dBare && dBare.nw > 0 && dBare.visible, 'D3b 裸图片 URL → 链接图（alt 留空）', JSON.stringify(dBare));
  ok(!!D && D.cards >= 2 && !D.imgs.some((i) => /example\.com/.test(i.src)),
    'D4 普通链接不渲染成图（linkLayer 卡片仍在）', JSON.stringify(D && { cards: D.cards }));
  const fbBadRemote = D && D.fallbacks.find((a) => a.href === 'https://img.test/missing.png');
  ok(!!fbBadRemote && fbBadRemote.text === '坏远端图' && fbBadRemote.target === '_blank' && /noopener/.test(fbBadRemote.rel),
    'D5 坏远端链接（代理 415）→ 回退普通 <a>（href/文本/rel 正确）', JSON.stringify(D && D.fallbacks));
  const fbBadLocal = D && D.fallbacks.find((a) => a.href === 'notfound-link.png');
  ok(!!fbBadLocal && fbBadLocal.text === '坏本地图', 'D6 坏本地链接（不存在）→ 回退普通 <a>', JSON.stringify(fbBadLocal));
  ok(!!D && !D.imgs.some((i) => /missing\.png|notfound-link\.png/.test(i.src)) && D.fails === 0,
    'D6b 坏链接图不落 nf-md-img-fail 占位（回退链接口径）', JSON.stringify(D && { fails: D.fails }));
  ok(!!D && D.imgs.every((i) => !i.visible || i.w <= D.contentWidth), 'D1b 链接图不超过内容列宽', JSON.stringify(D && D.imgs.map((i) => i.w)));

  // D7：不直连外域 / 零 HEAD / 同 URL 复用同一代理 src。
  await sleep(500);
  const outbound = allReqs.filter((r) => r.host === 'img.test');
  const heads = allReqs.filter((r) => r.method === 'HEAD' && /img\.test|api\/link\/img/.test(r.url));
  const srcsForPic = (D ? D.imgs : []).filter((i) => i.src.includes('img.test%2Fpic.png')).map((i) => i.src);
  ok(outbound.length === 0 && proxyReqs.every((r) => r.method === 'GET'), 'D7 不直连外域（img.test 零请求）、零 HEAD', JSON.stringify({ outbound, proxyReqs }));
  ok(srcsForPic.length === 2 && new Set(srcsForPic).size === 1, 'D7b 同一远程图复用同一代理 src（不重复下载）', JSON.stringify(srcsForPic));
  ok(nfReqs.every((r) => r.hasTicket && !r.hasToken), 'D7c 本地图每次 /api/nf-file 带票、URL 无全局 token');

  const realConsoleErrors = consoleErrors.filter((m) => !/Failed to load resource|resource load failed/.test(m));
  ok(pageErrors.length === 0, 'D8 零 pageerror', pageErrors.join(' | '));
  ok(realConsoleErrors.length === 0, 'D8b 零 console error', realConsoleErrors.join(' | '));

  // 文档面截图（含图 + 回退链接）
  const shotEl = async (name, sel) => {
    const loc = page.locator(sel).first();
    if (!(await loc.count())) return;
    try { await loc.scrollIntoViewIfNeeded(); } catch { /* in view */ }
    await sleep(200);
    try { await loc.screenshot({ path: join(SHOTS_DIR, name) }); } catch { /* zero box */ }
  };
  await cleanShot(page);
  await page.screenshot({ path: join(SHOTS_DIR, 'desktop-doc-link-images.png') });
  await shotEl('desktop-doc-link-image-remote.png', `${V} img[alt="远程链接图"]`);
  await shotEl('desktop-doc-fallback-links.png', `${V} p:has(a.nf-md-link-img-fallback)`);

  // 点本地链接图 → Canvas 图片页签（P16 矩阵，既有交互一致；灯箱未占位）
  const dPt = await page.evaluate((sel) => {
    const el = document.querySelector(`${sel} img[alt="本地链接图"]`);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width };
  }, V);
  if (dPt && dPt.w > 0) {
    await page.mouse.click(dPt.x, dPt.y);
    await sleep(900);
    const st2 = await page.evaluate(() => ({
      lb: !!document.querySelector('.nf-lightbox.on[data-nf-lb-gallery="on"]'),
      imgs: [...document.querySelectorAll('.nf-lightbox img')].map((i) => String(i.currentSrc || i.src || '').slice(0, 120)),
    }));
    ok(st2.lb && st2.imgs.length >= 1, 'D1c 点本地链接图 → 统一灯箱画廊（与既有图片交互一致）', JSON.stringify(st2));
    await page.locator('.nf-lightbox > .nf-lightbox-close').click();
    await page.waitForFunction(() => !document.querySelector('.nf-lightbox.on'), null, { timeout: 5000 });
  } else ok(false, 'D1c 点本地链接图 → 统一灯箱画廊（图不在）');
  writeFileSync(join(SHOTS_DIR, 'readings.json'), JSON.stringify({ U, D, proxyReqs, nfReqs }, null, 2));

  /* ── M 手机端（390×844） ── */
  const mobile = await boot(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mp = mobile.page;
  await openMdTab(mp, { absPath: MD_PATH, content: MD_CONTENT, title: 'link-images.md' });
  await sleep(1800);
  const MV = await mp.evaluate(() => {
    const root = document.querySelector('.canvas-tab-pane.active .canvas-md-viewer');
    if (!root) return null;
    const imgs = [...root.querySelectorAll('img')].map((im) => {
      const r = im.getBoundingClientRect();
      return { alt: im.getAttribute('alt') || '', nw: im.naturalWidth || 0, w: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right) };
    });
    return {
      imgs,
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      rootScrollWidth: root.scrollWidth,
      rootClientWidth: root.clientWidth,
      fallbacks: root.querySelectorAll('a.nf-md-link-img-fallback').length,
    };
  });
  ok(!!MV && MV.imgs.filter((i) => i.nw > 0).length >= 4, 'M1 手机端文档链接图真出图', JSON.stringify(MV && MV.imgs));
  ok(!!MV && MV.imgs.every((i) => i.right <= MV.innerWidth + 1 && i.left >= -1), 'M1b 手机端文档图不超视口', JSON.stringify(MV && { innerWidth: MV.innerWidth, imgs: MV.imgs }));
  ok(!!MV && MV.rootScrollWidth <= MV.rootClientWidth + 1 && MV.scrollWidth <= MV.innerWidth + 1,
    'M1c 手机端文档无横向溢出', JSON.stringify(MV && { scrollWidth: MV.scrollWidth, innerWidth: MV.innerWidth, rsw: MV.rootScrollWidth, rcw: MV.rootClientWidth }));
  ok(!!MV && MV.fallbacks === 2, 'M1d 手机端坏链接图同样回退普通链接', String(MV && MV.fallbacks));
  await cleanShot(mp);
  await mp.screenshot({ path: join(SHOTS_DIR, 'mobile-doc-link-images.png') });
  const mPt = await mp.evaluate(() => {
    const el = document.querySelector('.canvas-tab-pane.active .canvas-md-viewer img[alt="远程链接图"]');
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width };
  });
  if (mPt && mPt.w > 0) {
    await mp.touchscreen.tap(mPt.x, mPt.y);
    await sleep(800);
    const mlb = await mp.evaluate(() => ({
      on: !!document.querySelector('.nf-lightbox.on'),
      imgs: [...document.querySelectorAll('.nf-lightbox img')].map((i) => String(i.currentSrc || i.src || '').slice(0, 140)),
    }));
    ok(mlb.on, 'M2 手机端点链接图开大图（既有 lightbox 画廊）', JSON.stringify(mlb));
    await mp.locator('.nf-lightbox > .nf-lightbox-close').click();
    await mp.waitForFunction(() => !document.querySelector('.nf-lightbox.on'), null, { timeout: 5000 });
  } else ok(false, 'M2 手机端点链接图开大图（图不在）');

  ok(mobile.pageErrors.length === 0, 'M3 手机端文档面零 pageerror', mobile.pageErrors.join(' | '));
  writeFileSync(join(SHOTS_DIR, 'mobile-readings.json'), JSON.stringify({ MV, proxyReqs: proxyReqs.length, nfReqs: nfReqs.length }, null, 2));
  await mobile.ctx.close();
} finally {
  await browser.close();
  webServer.close();
  try { rmSync(FIX, { recursive: true, force: true }); } catch { /* best effort */ }
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAIL`);
process.exit(failed === 0 ? 0 : 1);
