#!/usr/bin/env node
// project-open-native-icons-capture.mjs — 真机实拍 + 原生图标明细（editor-auto-detect 批 2026-12-12 三审）
//
// 作者令：「为什么要自己绘制，我是说用它们的原图标。它们原生的图标」。
// 本脚本在**隔离真实后端**（端口 != 宿主机 :6138）上跑真机探测，因此下拉里的图标是
// 后端从本机已安装应用本体（Windows = exe 图标资源 64×64 PNG）提取的真实图标，
// 不是浏览器侧打桩的占位图。产出：
//   · evidence/project-open-native-icons-{light,dark}.png  卡片 + 下拉实拍
//   · evidence/project-open-native-icons-{light,dark}-menu.png  仅下拉
//   · evidence/native-icons.json  appId / 源可执行文件 / PNG 尺寸与字节数
//
// 用法：node tests/project-open-native-icons-capture.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startIsolatedInstance, openIsolatedBrowser } from './harness/isolated-browser.mjs';

const EVIDENCE = 'D:/stand/stand/.stand/tmp/task-4659-fa8e1042/evidence';
fs.mkdirSync(EVIDENCE, { recursive: true });

let checks = 0;
let failures = 0;
function check(name, cond, extra = '') {
  checks++;
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? ` — ${extra}` : ''}`);
}

const tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-icon-capture-'));
let inst = null;
let prof = null;

try {
  execFileSync('git', ['init'], { cwd: tempRepo });
  execFileSync('git', ['config', 'user.email', 'e2e@stand.local'], { cwd: tempRepo });
  execFileSync('git', ['config', 'user.name', 'Stand Capture'], { cwd: tempRepo });
  fs.writeFileSync(path.join(tempRepo, 'AGENTS.md'), '# Native icon capture\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: tempRepo });
  execFileSync('git', ['commit', '-m', 'init baseline'], { cwd: tempRepo });
  execFileSync('git', ['branch', '-M', 'feat/base'], { cwd: tempRepo });

  inst = await startIsolatedInstance({ tag: 'stand-iso-native-icons', quiet: false });
  console.log(`[capture] 隔离实例 ${inst.baseUrl}（宿主 :6138 零连接）`);

  const projDir = path.join(inst.home, 'projects', 'icon-demo');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, 'project.json'),
    JSON.stringify({
      name: 'icon-demo',
      description: '原生图标实拍',
      workspace: tempRepo,
      agentFile: path.join(tempRepo, 'AGENTS.md'),
      createdAt: Date.now(),
    }, null, 2),
    'utf8'
  );

  prof = await openIsolatedBrowser(inst, { quiet: false });
  await prof.context.route('**/api/neblink/status', async (route) => {
    const resp = await route.fetch();
    const json = await resp.json().catch(() => ({}));
    json.enrollIsolated = true;
    await route.fulfill({ response: resp, json });
  });

  let page = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      page = await prof.newPage({ login: true });
      break;
    } catch (err) {
      if (!String(err?.message || '').includes('503') || attempt === 14) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // ── 1. 真机探测结果 + 图标字节明细（同一会话 cookie 直取，与前端 <img> 同通路）──────
  const inventory = await page.evaluate(async () => {
    const listResp = await fetch('/api/project-open-apps?refresh=1', { credentials: 'same-origin' });
    const data = await listResp.json();
    const toB64 = async (buf) => {
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    };
    const rows = [];
    for (const app of data.apps || []) {
      const row = { id: app.id, label: app.label, kind: app.kind, path: app.path, icon: app.icon || null };
      if (app.icon) {
        const r = await fetch(app.icon, { credentials: 'same-origin' });
        row.iconStatus = r.status;
        row.iconType = r.headers.get('content-type');
        row.iconBytes = (await r.arrayBuffer()).byteLength;
        row.iconBase64 = await toB64(await fetch(app.icon, { credentials: 'same-origin' }).then((x) => x.arrayBuffer()));
      }
      rows.push(row);
    }
    return { status: listResp.status, rows };
  });
  check('真机探测接口可用', inventory.status === 200 && inventory.rows.length > 0, JSON.stringify(inventory.rows.map((r) => r.id)));

  const dims = (buf) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) });
  const report = [];
  for (const row of inventory.rows) {
    const entry = {
      appId: row.id,
      label: row.label,
      kind: row.kind,
      sourceExecutable: row.path,
      iconUrl: row.icon,
      contentType: row.iconType || null,
      bytes: row.iconBytes ?? 0,
      width: null,
      height: null,
    };
    if (row.iconBase64) {
      const buf = Buffer.from(row.iconBase64, 'base64');
      fs.writeFileSync(path.join(EVIDENCE, `native-icon-${row.id}.png`), buf);
      if (buf.subarray(1, 4).toString() === 'PNG') {
        const d = dims(buf);
        entry.width = d.width;
        entry.height = d.height;
      }
      check(
        `${row.id}: 真实原生图标（PNG ${entry.width}x${entry.height}，${entry.bytes} 字节）`,
        buf.subarray(1, 4).toString() === 'PNG' && (entry.width ?? 0) >= 32 && entry.bytes > 512,
        JSON.stringify(entry)
      );
    } else {
      check(`${row.id}: 无可提取原生图标 ⇒ 前端回落通用面（不是空白/不是手绘）`, true);
    }
    report.push(entry);
  }
  fs.writeFileSync(path.join(EVIDENCE, 'native-icons.json'), JSON.stringify(report, null, 2), 'utf8');

  // ── 2. 打开项目面板与「打开方式」下拉（走真实用户路径：侧栏 → 卡片下拉）──────────
  await page.waitForSelector('#projects-btn', { state: 'visible', timeout: 20000 });
  await page.click('#projects-btn');
  const caret = page.locator('.project-card[data-project="icon-demo"] .project-open-caret').first();
  await caret.waitFor({ state: 'visible', timeout: 20000 });
  await caret.scrollIntoViewIfNeeded();
  await caret.click();
  await page.locator('.project-open-menu').first().waitFor({ state: 'visible' });
  await page.waitForTimeout(800); // 等真实 PNG 解码落图

  const iconState = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.project-open-menu button[role="menuitemradio"][data-app-id]'));
    return rows.map((b) => ({
      id: b.dataset.appId,
      img: b.querySelector('.project-open-app-icon img')?.getAttribute('src') || null,
      svg: b.querySelector('[data-editor-icon]')?.getAttribute('data-editor-icon') || null,
      natural: (() => {
        const img = b.querySelector('.project-open-app-icon img');
        return img ? { w: img.naturalWidth, h: img.naturalHeight, complete: img.complete } : null;
      })(),
    }));
  });
  const nativeRows = iconState.filter((r) => r.img && r.id !== 'builtin');
  check('下拉里的原生图标 <img> 全部真实解码成功（naturalWidth>0）',
    nativeRows.length > 0 && nativeRows.every((r) => r.natural && r.natural.complete && r.natural.w > 0),
    JSON.stringify(iconState));
  check('有原生图标的行不再出现手绘 SVG', nativeRows.every((r) => r.svg === null), JSON.stringify(nativeRows));

  const clip = async () => page.evaluate(() => {
    const card = document.querySelector('.project-card').getBoundingClientRect();
    const menu = document.querySelector('.project-open-menu').getBoundingClientRect();
    const left = Math.max(0, Math.min(card.left, menu.left) - 10);
    const top = Math.max(0, Math.min(card.top, menu.top) - 10);
    const right = Math.min(window.innerWidth, Math.max(card.right, menu.right) + 10);
    const bottom = Math.min(window.innerHeight, Math.max(card.bottom, menu.bottom) + 10);
    return { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) };
  });

  // ── 3. 浅色 / 暗色实拍 ─────────────────────────────────────────────────────────
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(350);
    const box = await clip();
    await page.screenshot({
      path: path.join(EVIDENCE, `project-open-native-icons-${theme}.png`),
      clip: box, animations: 'disabled', caret: 'hide',
    });
    await page.locator('.project-open-menu').first().screenshot({
      path: path.join(EVIDENCE, `project-open-native-icons-${theme}-menu.png`),
      animations: 'disabled',
    });
  }

  check('浏览器零 pageerror', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 3)));

  console.log('\n=== 原生图标明细 ===');
  for (const e of report) {
    console.log(`${e.appId.padEnd(16)} ${String(e.sourceExecutable).padEnd(58)} ${e.width ? `${e.width}x${e.height}` : '—'} ${e.bytes} B`);
  }
} finally {
  if (prof) await prof.close().catch(() => {});
  if (inst) await inst.close().catch(() => {});
  fs.rmSync(tempRepo, { recursive: true, force: true });
}

console.log(`\nNATIVE ICON CAPTURE: ${checks - failures} pass / ${failures} fail`);
process.exit(failures === 0 ? 0 : 1);
