#!/usr/bin/env node
// s0-1-viewport-safe-area.spec.mjs — 段 0 S0-1（手机视口/安全区/刘海/手势条）机检腿。
//
// 段 0 判据（追踪报告 §2 S0-1）：
//   ① 手机视口 100dvh 而非 100vh（iOS 地址栏伸缩不裁切）；
//   ② safe-area 让位（刘海 / 手势条）—— 能机检的静态规则 + 实视口布局几何；
//   ③ 底部输入区/dock 在视口内，不遮挡（零端口装置，390×844 与 375×667 两格）。
//
// 真机项（刘海/手势条真实内边距、软键盘弹起避让）在真机浏览器里才有真实
// env(safe-area-inset-*) 值与虚拟键盘 —— 本 spec 只落可机检部分，真机项在报告
// 走查表标「待随包真机验证」并给步骤，不用桌面模拟冒充。
//
// 用法：node tests/s0-1-viewport-safe-area.spec.mjs [--evidence-dir <dir>]
// Exit：0 全绿；1 有违例。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');

const argv = process.argv.slice(2);
const evIdx = argv.indexOf('--evidence-dir');
const EVIDENCE = evIdx >= 0
  ? argv[evIdx + 1]
  : (process.env.S0_EVIDENCE_DIR || join(ROOT, '..', '..', 'tmp', 'app-stage0-pwa-20261219', 'evidence', 's0-1-viewport'));
mkdirSync(EVIDENCE, { recursive: true });

let failures = 0;
const readings = [];
function check(name, cond, detail) {
  readings.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  — ' + JSON.stringify(detail) : ''}`);
  if (!cond) failures += 1;
}

// ── 静态规则（index.html / CSS 源码）────────────────────────────────────────
const indexHtml = readFileSync(join(WEB, 'index.html'), 'utf8');
const mobileCss = readFileSync(join(WEB, 'css', 'mobileLayer.css'), 'utf8');
const baseCss = readFileSync(join(WEB, 'css', 'base.css'), 'utf8');

check('static: viewport meta has viewport-fit=cover + width=device-width',
  /<meta\s+name="viewport"[^>]*viewport-fit=cover/i.test(indexHtml) && /<meta\s+name="viewport"[^>]*width=device-width/i.test(indexHtml),
  (indexHtml.match(/<meta\s+name="viewport"[^>]*>/) || [''])[0]);
check('static: manifest link present (S0-5)',
  /<link\s+rel="manifest"\s+href="manifest\.webmanifest">/.test(indexHtml));
check('static: mobile layer height uses 100dvh/100svh, not bare 100vh',
  /height:\s*100dvh/.test(mobileCss) && /height:\s*100svh/.test(mobileCss),
  { dvh: (mobileCss.match(/100dvh/g) || []).length, svh: (mobileCss.match(/100svh/g) || []).length });
check('static: safe-area env() used for top and bottom insets in mobile CSS',
  /env\(safe-area-inset-top/.test(mobileCss) && /env\(safe-area-inset-bottom/.test(mobileCss),
  {
    top: (mobileCss.match(/env\(safe-area-inset-top/g) || []).length,
    bottom: (mobileCss.match(/env\(safe-area-inset-bottom/g) || []).length,
  });
check('static: body base height rule documented as 100vh overridden by mobile layer dvh',
  /height:\s*100vh/.test(baseCss) && /body\.mobile-layer/.test(mobileCss));

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const API_STUBS = {
  '/api/neblink/status': { body: { loggedIn: true, relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] } },
  '/api/bots': { body: { bots: [] } },
  '/api/nf-authcheck': { status: 204 },
};
const CONFIG = { llm: { providers: {} }, features: { bot: true, friends: true } };

function measure() {
  const f = (n) => Math.round(n * 100) / 100;
  const R = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return { top: f(r.top), bottom: f(r.bottom), left: f(r.left), right: f(r.right), width: f(r.width), height: f(r.height) };
  };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return {
    innerWidth: vw,
    innerHeight: vh,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    bodyClass: document.body.className,
    mobileLayer: document.body.classList.contains('mobile-layer'),
    inputArea: R('#input-area'),
    mobileDock: R('#mobile-dock'),
    chat: R('#chat'),
    docOverflowX: document.documentElement.scrollWidth - vw,
  };
}

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod.playwright || pw.mod);
try {
  for (const vp of [{ w: 390, h: 844, tag: '390x844' }, { w: 375, h: 667, tag: '375x667' }]) {
    const s = await createSession(browser, {
      width: vp.w, height: vp.h, isMobile: true, hasTouch: true, userAgent: IPHONE_UA,
      colorScheme: 'light', locale: 'zh-CN', apiStubs: API_STUBS,
    });
    await s.boot({ sessionId: 's0-root', sessions: [{ id: 's0-root', name: 'Nebula', agentName: 'Nebula' }], config: CONFIG, messages: [] });
    await s.page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
    await settle(s.page, 400);
    const m = await s.page.evaluate(measure);
    const tag = `${vp.w}x${vp.h}`;
    check(`[${tag}] body.mobile-layer active`, m.mobileLayer === true, { bodyClass: m.bodyClass });
    check(`[${tag}] no horizontal overflow`, m.docOverflowX <= 1, { scrollWidth: m.scrollWidth, innerWidth: m.innerWidth });
    check(`[${tag}] #chat present within viewport`, !!m.chat && m.chat.top >= -1 && m.chat.left >= -1 && m.chat.right <= vp.w + 1,
      m.chat);
    check(`[${tag}] #input-area in viewport (both edges)`, !!m.inputArea && m.inputArea.top >= 0 && m.inputArea.bottom <= vp.h + 1, m.inputArea);
    check(`[${tag}] #mobile-dock in viewport (bottom edge)`, !!m.mobileDock && m.mobileDock.bottom <= vp.h + 1 && m.mobileDock.left >= -1 && m.mobileDock.right <= vp.w + 1,
      m.mobileDock);
    await s.page.screenshot({ path: join(EVIDENCE, `s0-1-viewport-${tag}.png`), animations: 'disabled', scale: 'css' });
    check(`[${tag}] zero JS errors`, s.errors.length === 0, s.errors.slice(0, 3));
    await s.close();
  }

  writeFileSync(join(EVIDENCE, 'readings.json'), JSON.stringify({ generatedAt: new Date().toISOString(), readings }, null, 2));
  console.log(`\n${failures === 0 ? 'ALL PASSED' : 'FAILURES: ' + failures} (${readings.length} checks) — evidence: ${EVIDENCE}`);
  process.exitCode = failures ? 1 : 0;
} finally {
  await browser.close();
}
