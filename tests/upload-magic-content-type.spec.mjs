// upload-magic-content-type.spec.mjs — #5432 上传按文件内容（魔数）定真实类型 · 端到端 spec
//
// 钉的端到端形状（真实隔离实例 + 真实浏览器页面，through the shipped page）：
//   ① 服务端魔数纠正（直打真实上传路由）：把 JPEG 字节命名成 mislabeled.png（声明
//      mimeType=image/png）POST /api/uploads/single ⇒ 响应 name=mislabeled.jpg、
//      mimeType=image/jpeg、path/resourceKey 后缀 .jpg；GET /uploads/<sid>/<file>
//      返回 Content-Type image/jpeg；页面 <img> 真显示（naturalWidth > 0）。
//   ② 真页面 UI 入口：#attach-btn 弹系统选文件对话框，喂入「名 retro-ui.png、声明
//      image/png、字节是 JPEG」的文件 ⇒ 真上传响应 mimeType 非 image/png（image/jpeg
//      或压缩件 image/webp）、name/path 后缀与之一致；填 #input + 点 #send-btn 发件，
//      attachmentsSaved 帧 name/path 同源；刷新后媒体行经 /uploads/ 真加载到字节
//      （naturalWidth > 0）、取图 Content-Type 与真实字节一致。
//
// 需真实例（instance-backed，见 playwright.config.mjs 同名名单）：
//   node tests/harness/isolated-browser.mjs up --tag magic
//   eval "$(node tests/harness/isolated-browser.mjs env --tag magic)"
//   BASE_URL=$BASE_URL NEBFLOW_TOKEN=$TOKEN NEBFLOW_HOME=$NEBFLOW_HOME_DIR npx playwright test tests/upload-magic-content-type.spec.mjs
//   node tests/harness/isolated-browser.mjs down --tag magic
//
// 禁跑生产实例（6138/8080/8097）；本 spec 只读它自己的隔离 home。
// 可选：MAGIC_EVIDENCE_DIR=<dir> ⇒ 落真页面截图（upload-magic-real-page.png）。

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { establishSession } from './helpers/session-rail.mjs';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:8094';
const NEBFLOW_HOME = process.env.NEBFLOW_HOME ?? process.env.NEBFLOW_HOME_DIR ?? '';
const EVIDENCE_DIR = process.env.MAGIC_EVIDENCE_DIR ?? '';
/** 隔离 harness 的 `env` 腿导出 TOKEN / NEBFLOW_TOKEN；两者都认。 */
function defaultToken() {
  const envTok = process.env.NEBFLOW_TOKEN ?? process.env.TOKEN;
  if (envTok) return envTok;
  if (!NEBFLOW_HOME) return '';
  try { return JSON.parse(readFileSync(join(NEBFLOW_HOME, 'auth.json'), 'utf8')); } catch { return ''; }
}
const TOKEN = defaultToken();

async function enter(page) {
  await page.addInitScript(() => { try { localStorage.setItem('nebflow_locale', 'zh-CN'); } catch { /* ignore */ } });
  await establishSession(BASE_URL, TOKEN, page);
  // The shipped page exposes its live store on window.Nebflow (main.js).
  await page.waitForFunction(() => {
    const n = window.Nebflow;
    return !!(n && n.activeSessionId && n.state && n.state.ws && n.state.ws.readyState === 1);
  }, null, { timeout: 45000 });
  await page.waitForSelector('#input', { state: 'visible', timeout: 20000 });
  await page.waitForSelector('#attach-btn', { state: 'visible', timeout: 20000 });
  await page.waitForTimeout(400);
}

test('mislabeled JPEG (.png name) upload: server corrects type, read-back mime is image/jpeg and the page displays it', async ({ page }) => {
  expect(TOKEN, 'TOKEN/NEBFLOW_TOKEN must be set for this instance-backed spec').toBeTruthy();

  const frames = [];
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => {
      const p = String(f.payload || '');
      if (p.includes('attachmentsSaved')) frames.push(p);
    });
  });

  await enter(page);
  const sid = await page.evaluate(() => window.Nebflow.activeSessionId);
  expect(sid, 'an active chat session is required').toBeTruthy();

  // ── ① 服务端魔数纠正：JPEG 字节 + .png 名 + 声明 image/png 直打上传路由 ─────────
  const direct = await page.evaluate(async () => {
    const makeJpegBlob = async () => {
      const c = document.createElement('canvas');
      c.width = 640; c.height = 420;
      const g = c.getContext('2d');
      g.fillStyle = '#1e3a8a'; g.fillRect(0, 0, 640, 420);
      g.fillStyle = '#f8fafc'; g.fillRect(40, 40, 560, 340);
      g.fillStyle = '#dc2626'; g.font = 'bold 44px sans-serif';
      g.fillText('JPEG bytes in a .png name', 56, 210);
      g.fillStyle = '#2563eb'; g.fillRect(60, 260, 220, 90);
      return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    };
    const blob = await makeJpegBlob();
    const sid = window.Nebflow.activeSessionId;
    const qs = new URLSearchParams({ sessionId: sid, name: 'mislabeled.png', mimeType: 'image/png' });
    const resp = await fetch(`/api/uploads/single?${qs}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob,
    });
    const json = await resp.json().catch(() => ({}));
    const base = String(json.path || '').split(/[\\/]/).pop() || '';
    const served = `/uploads/${encodeURIComponent(sid)}/${encodeURIComponent(base)}`;
    const g = await fetch(served, { credentials: 'same-origin' });
    const ct = g.headers.get('content-type') || '';
    const bytes = (await g.arrayBuffer()).byteLength;
    const img = document.createElement('img');
    img.id = 'magic-e2e-direct-img';
    img.src = served;
    document.body.appendChild(img);
    const loaded = await new Promise((res) => {
      img.onload = () => res({ ok: true, nw: img.naturalWidth, nh: img.naturalHeight });
      img.onerror = () => res({ ok: false, nw: 0, nh: 0 });
    });
    img.remove();
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return { sid, uploadStatus: resp.status, json, served, getStatus: g.status, ct, bytes, loaded, jpegB64: btoa(bin) };
  });

  expect(direct.uploadStatus, JSON.stringify(direct.json)).toBe(200);
  expect(direct.json.ok, JSON.stringify(direct.json)).toBe(true);
  expect(direct.json.name, 'stored name must be corrected from the magic bytes').toBe('mislabeled.jpg');
  expect(direct.json.mimeType, 'outward mime must be corrected from the magic bytes').toBe('image/jpeg');
  expect(String(direct.json.path || '')).toMatch(/\.jpg$/);
  expect(String(direct.json.resourceKey || '')).toMatch(/\.jpg$/);
  expect(direct.getStatus).toBe(200);
  expect(direct.ct).toContain('image/jpeg');
  expect(direct.bytes).toBeGreaterThan(1000);
  expect(direct.loaded, 'the corrected URL must render in a page <img>').toEqual({ ok: true, nw: 640, nh: 420 });

  // ── ② 真页面 UI 入口：文件选择器喂入「retro-ui.png + image/png + JPEG 字节」─────
  const jpegBuf = Buffer.from(direct.jpegB64, 'base64');
  const uploadWait = page.waitForResponse(
    (r) => r.url().includes('/api/uploads/single') && r.request().method() === 'POST',
    { timeout: 30000 },
  );
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#attach-btn')]);
  await chooser.setFiles({ name: 'retro-ui.png', mimeType: 'image/png', buffer: jpegBuf });
  const uploadResp = await uploadWait;
  expect(uploadResp.status(), 'file upload must succeed').toBe(200);
  const uploaded = await uploadResp.json();
  expect(uploaded.ok, JSON.stringify(uploaded)).toBe(true);
  expect(String(uploaded.mimeType), 'uploaded mime must reflect real image bytes, not the declared image/png').toMatch(/^image\/(jpeg|webp)$/);
  const extForCt = uploaded.mimeType.includes('webp') ? /\.webp$/i : /\.jpe?g$/i;
  expect(String(uploaded.name), 'stored name must match the real image type').toMatch(extForCt);
  expect(String(uploaded.path), 'stored path must match the real image type').toMatch(extForCt);

  // send through the real composer
  await page.fill('#input', 'upload magic e2e');
  await page.click('#send-btn');
  await expect.poll(() => frames.length, { timeout: 20000 }).toBeGreaterThan(0);
  const saved = JSON.parse(frames[frames.length - 1]);
  const savedAtt = (saved.attachments || [])[0];
  expect(savedAtt, 'attachmentsSaved must carry the attachment').toBeTruthy();
  expect(savedAtt.type).toBe('image');
  expect(String(savedAtt.name), 'persisted row name must match the real mime').toMatch(extForCt);
  expect(String(savedAtt.path || ''), 'persisted path must live under the uploads root').toMatch(/[\\/]uploads[\\/]/);
  expect(String(savedAtt.path || '')).toMatch(extForCt);

  // ── ③ 刷新：媒体行经 /uploads/ 真加载到字节；截图留证 ───────────────────────────
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!(window.Nebflow && window.Nebflow.activeSessionId), null, { timeout: 30000 });
  const img = page.locator('.row.pop-artifact.user-media img.pop-img').last();
  await expect(img).toBeVisible({ timeout: 20000 });
  const src = await img.getAttribute('src');
  expect(String(src), 'restored media row must resolve through the uploads route').toContain('/uploads/');
  await expect
    .poll(async () => img.evaluate((el) => ({ w: el.naturalWidth, failed: el.dataset.nfMediaFailed || '' })), { timeout: 20000 })
    .toEqual({ w: expect.any(Number), failed: '' });
  expect(await img.evaluate((el) => el.naturalWidth), 'bytes must really load (裂图 = naturalWidth 0)').toBeGreaterThan(0);
  await expect(img).not.toHaveClass(/nf-img-failed/);

  const servedCheck = await page.evaluate(async (u) => {
    const r = await fetch(u, { credentials: 'same-origin' });
    return { status: r.status, ct: r.headers.get('content-type') || '', bytes: (await r.arrayBuffer()).byteLength };
  }, String(src));
  expect(servedCheck.status).toBe(200);
  expect(servedCheck.ct).toMatch(/^image\/(jpeg|webp)/);
  expect(servedCheck.bytes).toBeGreaterThan(1000);

  if (EVIDENCE_DIR) {
    await img.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(EVIDENCE_DIR, 'upload-magic-real-page.png') });
  }
});
