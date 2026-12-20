#!/usr/bin/env node
// s0-3-local-retention.spec.mjs — 段 0 S0-3（本地留存：草稿/展开状态/已读位置）刷新恢复机检。
//
// 判据（追踪报告 §2 S0-3）：刷新页面后
//   ① 输入框草稿恢复（localStorage nebflow.perSessionDrafts.v1，键 sess:<id>）；
//   ② 侧栏文件夹展开状态恢复（deviceScopedKey('expanded_folders')）；
//   ③ 好友会话已读位置恢复（localStorage nebflow.convReadingPositions.v1，锚点 ±2px）。
// 媒体离线/缓存项另见 s0-3-offline-media.spec.mjs。
//
// 用法：node tests/s0-3-local-retention.spec.mjs [--evidence-dir <dir>]

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const argv = process.argv.slice(2);
const evIdx = argv.indexOf('--evidence-dir');
const EVIDENCE = evIdx >= 0
  ? argv[evIdx + 1]
  : (process.env.S0_EVIDENCE_DIR || join(ROOT, '..', '..', 'tmp', 'app-stage0-pwa-20261219', 'evidence', 's0-3-local-retention'));
mkdirSync(EVIDENCE, { recursive: true });

let failures = 0;
const readings = [];
function check(name, cond, detail) {
  readings.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  — ' + JSON.stringify(detail) : ''}`);
  if (!cond) failures += 1;
}

const NOW = 1797000000000;
const ROOT_SID = 's0-root';
const CONFIG = { llm: { providers: {} }, features: { bot: true, friends: true } };
const API_STUBS = {
  '/api/neblink/status': { body: { loggedIn: true, device: { deviceId: 'd1', id: 'd1', name: 'This Device', platform: 'windows' }, peers: [] } },
  '/api/bots': { body: { bots: [] } },
  '/api/nf-authcheck': { status: 204 },
};

function msg(id, senderId, body, minutesAgo) {
  return { id, senderId, kind: 'text', body, createdAt: new Date(NOW - minutesAgo * 60000).toISOString() };
}
const LIN_MSGS = Array.from({ length: 40 }, (_, i) => msg(
  100 + i, i % 2 ? 'u-lin' : 'me',
  `lin message ${i + 1}: readable text for scroll position anchoring ${i + 1}`,
  40 - i,
));
const FM_SEED = {
  self: { userId: 'me', username: 'me', email: 'me@example.com', displayName: 'Me', avatar: '' },
  users: [],
  friends: [{ userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '', since: new Date(NOW).toISOString() }],
  incoming: [], outgoing: [],
  conversations: [
    { conversationId: 'c-lin', friend: { userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '' }, lastMessage: LIN_MSGS[LIN_MSGS.length - 1], unreadCount: 0 },
  ],
  messages: { 'c-lin': LIN_MSGS },
  groups: [], groupInvites: [], groupMembers: {},
};

const FOLDERS = [{ id: 'f-work', name: '工作', parentId: null }];
const FOLDER_SESSIONS = [
  { id: ROOT_SID, name: 'Nebula', agentName: 'Nebula' },
  { id: 's-bot', name: '周报助手', sessionKind: 'bot', lastPreview: '文件夹内的会话', lastMessageAt: NOW, folderId: 'f-work' },
];

async function sendSessionList(s) {
  await s.frame({ type: 'sessionList', sessionId: ROOT_SID, activeId: ROOT_SID, folders: FOLDERS, sessions: FOLDER_SESSIONS });
  await settle(s.page, 300);
}

async function snapshotFlow(page) {
  return page.evaluate(() => {
    const flow = document.querySelector('.fm-flow');
    if (!flow) return { found: false };
    const fr = flow.getBoundingClientRect();
    const rows = [...flow.children].filter((el) => el.dataset && el.dataset.messageId);
    let anchor = null;
    for (const el of rows) {
      const r = el.getBoundingClientRect();
      if (r.height <= 0) continue;
      const top = r.top - fr.top;
      if (top + r.height > 0.5) {
        anchor = { id: el.dataset.messageId, top: Math.round(top * 100) / 100 };
        break;
      }
    }
    return { found: true, anchor, count: rows.length, scrollTop: Math.round(flow.scrollTop), gap: Math.round(flow.scrollHeight - flow.clientHeight - flow.scrollTop) };
  });
}

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod.playwright || pw.mod);
try {
  // ── ① 草稿 + ② 侧栏文件夹展开状态 ─────────────────────────────────────────
  const s = await createSession(browser, {
    width: 1440, height: 900, colorScheme: 'light', locale: 'zh-CN', apiStubs: API_STUBS,
  });
  await s.boot({ sessionId: ROOT_SID, sessions: FOLDER_SESSIONS, config: CONFIG, messages: [] });
  await sendSessionList(s);

  // ① 草稿
  const DRAFT = 'S0-3 草稿：刷新后应当还在';
  await s.page.fill('#input', DRAFT);
  await settle(s.page, 250);
  const draftStoreBefore = await s.page.evaluate(() => localStorage.getItem('nebflow.perSessionDrafts.v1'));
  check('draft stored in localStorage under sess:<id>', !!draftStoreBefore && draftStoreBefore.includes(ROOT_SID) && draftStoreBefore.includes(DRAFT), draftStoreBefore);

  // ② 展开状态（expandedFolders）：
  //    当前外壳基线 index.html 不含 #session-list（单会话侧栏重排后文件夹树在实跑
  //    构建里休眠，tests/pickeruni-unified.spec.mjs S12 已有基线登记），renderSessionSidebar
  //    会 early-return。因此本条走**状态与持久化真实路径**：toggleFolder() 写
  //    state.expandedFolders + localStorage；整页重载后新 state 初始化再从
  //    localStorage 水合回来（state.js:129）。DOM 渲染腿标为休眠/不在当前外壳，不伪造。
  const mountDormant = await s.page.evaluate(() => document.getElementById('session-list') === null);
  check('baseline: #session-list mount absent (folder tree dormant in current shell — documented)', mountDormant === true, { mountDormant });
  await s.page.evaluate(async () => { const sb = await import('/js/sidebar.js'); sb.toggleFolder('f-work'); });
  await settle(s.page, 200);
  const expandedOk = await s.page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    return {
      inState: st.expandedFolders.has('f-work'),
      keys: Object.keys(localStorage).filter((k) => k.endsWith('expanded_folders')),
      stored: Object.keys(localStorage).filter((k) => k.endsWith('expanded_folders')).map((k) => localStorage.getItem(k)),
    };
  });
  check('folder expansion recorded in state.expandedFolders', expandedOk.inState === true, expandedOk);
  check('expanded fold persisted to localStorage', expandedOk.stored.some((v) => (v || '').includes('f-work')), expandedOk);
  await s.page.screenshot({ path: join(EVIDENCE, 's0-3-before-reload.png'), animations: 'disabled', scale: 'css' });

  await s.page.reload({ waitUntil: 'domcontentloaded' });
  await s.boot({ sessionId: ROOT_SID, sessions: FOLDER_SESSIONS, config: CONFIG, messages: [] });
  await sendSessionList(s);
  const draftAfter = await s.page.inputValue('#input');
  check('draft restored after reload', draftAfter === DRAFT, draftAfter);
  const expandedAfter = await s.page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    return {
      inState: st.expandedFolders.has('f-work'),
      stored: Object.keys(localStorage).filter((k) => k.endsWith('expanded_folders')).map((k) => localStorage.getItem(k)),
    };
  });
  check('folder expanded state restored after reload (rehydrated from localStorage)', expandedAfter.inState === true && expandedAfter.stored.some((v) => (v || '').includes('f-work')), expandedAfter);
  await s.page.screenshot({ path: join(EVIDENCE, 's0-3-after-reload.png'), animations: 'disabled', scale: 'css' });
  check('retention page zero JS errors', s.errors.length === 0, s.errors.slice(0, 3));
  await s.close();

  // ── ③ 已读位置（好友会话）刷新恢复 ────────────────────────────────────────
  const r = await createSession(browser, {
    width: 1440, height: 900, colorScheme: 'light', locale: 'zh-CN', apiStubs: API_STUBS,
  });
  await r.page.addInitScript((seed) => {
    try {
      localStorage.setItem('fm_api_mock', '1');
      localStorage.setItem('fm_api_mock_seed', seed);
      localStorage.setItem('fm_api_mock_delay', '15');
      localStorage.setItem('nebflow_locale', 'zh-CN');
    } catch { /* ignore */ }
  }, JSON.stringify(FM_SEED));
  await r.boot({ sessionId: ROOT_SID, sessions: [{ id: ROOT_SID, name: 'Nebula', agentName: 'Nebula', updatedAt: NOW + 10 }], config: CONFIG, messages: [] });

  async function openLinConv(page) {
    if (!(await page.locator('#fm-conversations .fm-conv-row').first().isVisible().catch(() => false))) {
      await page.locator('#messages-btn').click();
    }
    const row = page.locator('#fm-conversations .fm-conv-row[data-conversation-id="c-lin"]');
    await row.waitFor({ state: 'visible', timeout: 10000 });
    await row.click();
    await page.waitForFunction(() => {
      const flow = document.querySelector('.fm-flow');
      return !!flow && flow.textContent.includes('lin message 40');
    }, null, { timeout: 10000 });
    await settle(page, 350);
  }

  await openLinConv(r.page);
  const flow = r.page.locator('.fm-flow');
  await flow.hover();
  for (let i = 0; i < 10; i++) {
    await r.page.mouse.wheel(0, -500);
    await r.page.waitForTimeout(120);
    const m = await snapshotFlow(r.page);
    if (m.scrollTop > 180 && m.gap > 260) break;
  }
  await settle(r.page, 400);
  // 等节流落盘（readingPosition 写入 localStorage）
  const storedPos = async () => r.page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('nebflow.convReadingPositions.v1') || '{}')['c-lin'] || null; } catch { return null; }
  });
  let saved = null;
  for (let i = 0; i < 20; i++) { saved = await storedPos(); if (saved) break; await r.page.waitForTimeout(100); }
  const before = await snapshotFlow(r.page);
  check('reading position scrolled to middle with anchor', before.found && before.anchor && before.scrollTop > 100 && before.gap > 150, before);
  check('reading position saved to localStorage', !!saved && String(saved.messageId) === String(before.anchor.id), saved);
  await r.page.screenshot({ path: join(EVIDENCE, 's0-3-reading-before-reload.png'), animations: 'disabled', scale: 'css' });

  await r.page.reload({ waitUntil: 'domcontentloaded' });
  await r.boot({ sessionId: ROOT_SID, sessions: [{ id: ROOT_SID, name: 'Nebula', agentName: 'Nebula', updatedAt: NOW + 10 }], config: CONFIG, messages: [] });
  await openLinConv(r.page);
  let restored = null;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    restored = await snapshotFlow(r.page);
    if (restored.found && restored.anchor && restored.anchor.id === String(before.anchor.id)
      && Math.abs(restored.anchor.top - before.anchor.top) <= 2) break;
    await r.page.waitForTimeout(100);
  }
  check('reading position restored after reload (anchor ±2px)',
    !!restored && restored.found && restored.anchor && restored.anchor.id === String(before.anchor.id)
      && Math.abs(restored.anchor.top - before.anchor.top) <= 2,
    { expected: before.anchor, restored: restored && restored.anchor });
  await r.page.screenshot({ path: join(EVIDENCE, 's0-3-reading-after-reload.png'), animations: 'disabled', scale: 'css' });
  check('reading page zero JS errors', r.errors.filter((e) => !/ResizeObserver loop/i.test(e)).length === 0, r.errors.slice(0, 3));
  await r.close();

  writeFileSync(join(EVIDENCE, 'readings.json'), JSON.stringify({ generatedAt: new Date().toISOString(), readings }, null, 2));
  console.log(`\n${failures === 0 ? 'ALL PASSED' : 'FAILURES: ' + failures} (${readings.length} checks) — evidence: ${EVIDENCE}`);
  process.exitCode = failures ? 1 : 0;
} finally {
  await browser.close();
}
