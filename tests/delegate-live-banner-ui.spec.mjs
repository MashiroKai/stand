#!/usr/bin/env node
// delegate-live-banner-ui.spec.mjs — #5165/#5167 复核验收：delegate 横幅流畅实时显示 +
// Delegate 会话 UI（顶部标题回滚为单行原高度、实时 diff/token 并入「运行中」胶囊、
// 悬浮顶带内容可从胶囊下方穿过、主输入框模型名限宽不影响权限/思考胶囊）。
//
// 用法：
//   node tests/delegate-live-banner-ui.spec.mjs [--web-root <dir>] [--tag after] [--out <dir>]
// 产出：<out>/<tag>-<viewport>-<theme>-*.png + <out>/<tag>-readings.json；FAIL ⇒ exit 1。

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const WEB_ROOT = resolve(arg('--web-root', join(REPO, 'src', 'main', 'resources', 'web')));
const TAG = arg('--tag', 'after');
const OUT = resolve(arg('--out', join(REPO, '.stand', 'tmp', 'wt-5165', 'evidence')));
const SHOTS = join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });

const ORIGIN = 'http://localhost:8899';
const ROOT_SID = 'delegate-ui-root';
const SID = 'delegate-ui-live-1';
const AGENT = '条几何纯扫描 · 无截断会话标题验证 ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 超长标题';
const LONG_MODEL = 'provider/very-long-model-name-abcdefghijklmnopqrstuvwxyz-0123456789';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

let failures = 0;
const checks = [];
const bottomReadings = [];
const ok = (name, cond, extra = '') => {
  checks.push({ name, ok: !!cond, extra });
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

const CARD = () => ({
  found: true, id: SID, name: '条几何纯扫描', project: 'stand', status: 'running',
  brief: '验证 delegate 实时统计与顶部无截断', createdAt: Date.now() - 9000,
  tokenUsage: { inputTokens: 6000, outputTokens: 1500, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 7500, rounds: 3 },
  diffStats: { additions: 0, deletions: 0, files: 0 },
});

async function boot(page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('nebflow_token', 'e2e-token');
      localStorage.setItem('stand_sw', '0');
      localStorage.setItem('nebflow_locale', 'zh-CN');
    } catch { /* noop */ }
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p.includes('/card/digest')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'ready', title: '', summary: '', source: 'cache' }) });
      }
      if (/\/api\/delegates\/[^/]+\/card$/.test(p)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CARD()) });
      }
      if (/\/api\/delegates\/[^/]+$/.test(p)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ record: { id: SID, name: AGENT, executor: 'claude', createdAt: Date.now() - 9000 }, live: { status: 'running' }, verdict: null, task: null, childrenCount: 0 }) });
      }
      if (p.includes('/api/agents/')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ current: LONG_MODEL, preferred: LONG_MODEL }) });
      }
      if (p.includes('/api/models/thinking-caps')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ caps: {} }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    if (p.startsWith('/agents/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB_ROOT, p));
    if (!file.startsWith(normalize(WEB_ROOT))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const send = (o) => ws.send(JSON.stringify(o));
    const config = () => send({ type: 'configData', config: '{}', configured: true, onboarding: 'done' });
    const sessions = () => send({
      type: 'sessionList',
      sessions: [{ id: ROOT_SID, name: 'root', agentName: 'Nebula' }, { id: SID, name: '条几何纯扫描', agentName: '条几何纯扫描' }],
      folders: [], activeId: ROOT_SID,
    });
    config(); sessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') config();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sessions();
      else if (m.type === 'getActiveAgents') send({ type: 'activeAgents', agents: [] });
      else if (m.type === 'getModelOptions') {
        send({ type: 'modelOptions', models: [{ ref: LONG_MODEL, label: '长模型' }], current: '', options: [] });
      } else if (m.type === 'getHistory') {
        const ts = Date.now() - 120000;
        const messages = [
          { type: 'user', content: '开始任务', timestamp: ts },
          { type: 'ai', text: '收到，开始执行。', timestamp: ts + 1000 },
        ];
        // 足够长的历史（手机 390×844 也能真滚动）：用于验证悬浮顶带下内容穿过/不被裁切。
        for (let i = 1; i <= 8; i++) {
          messages.push({ type: 'user', content: `历史消息 ${i}：核对第 ${i} 段面板悬浮样式与内容滚动。`, timestamp: ts + i * 2000 });
          messages.push({ type: 'ai', text: `第 ${i} 轮处理完成：标题保持单行原高度，实时读数并入运行中胶囊。`, timestamp: ts + i * 2000 + 800 });
        }
        send({
          type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId,
          messages, total: messages.length, offset: 0, hasMore: false,
        });
      }
    });
  });
  await page.goto(ORIGIN + '/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, ROOT_SID, { timeout: 20000 });
  await page.waitForTimeout(250);
}

const inject = (page, obj) => page.evaluate(async (o) => {
  const s = (await import('/js/state.js')).default;
  s.ws.onmessage({ data: JSON.stringify(o) });
}, obj);

const POPUP_READ = () => {
  const overlay = document.querySelector('.bgagent-overlay');
  if (!overlay) return null;
  const rect = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: +b.left.toFixed(2), y: +b.top.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2),
      right: +b.right.toFixed(2), bottom: +b.bottom.toFixed(2),
      text: (el.textContent || '').trim(),
      scrollW: el.scrollWidth, clientW: el.clientWidth,
      scrollH: el.scrollHeight, clientH: el.clientHeight,
      whiteSpace: cs.whiteSpace, overflow: cs.overflow, textOverflow: cs.textOverflow,
      background: cs.backgroundColor, pointerEvents: cs.pointerEvents, position: cs.position,
      fontVariantNumeric: cs.fontVariantNumeric, hidden: el.hidden === true,
    };
  };
  const q = (sel) => overlay.querySelector(sel);
  const bar = q('#bgagent-bottom-bar');
  const modal = q('.flow-agent-modal');
  const chat = q('.flow-agent-chat');
  const head = q('.bgagent-mobile-heading') || q('.bgagent-floating-header');
  const title = q('.bgagent-title-capsule') || q('.bgagent-mobile-title');
  const pill = q('.bgagent-bottom-pill');
  const statusPill = q('.bgagent-status-pill');
  const statusChipEl = q('#bgagent-status-chip');
  const heading = q('.bgagent-mobile-heading');
  const headCenter = q('.bgagent-head-center');
  const tokEl = q('#bgagent-stat-tokens');
  const diffEl = q('#bgagent-stat-diff');
  const statsHost = tokEl && statusChipEl && statusChipEl.contains(tokEl)
    ? statusChipEl
    : (tokEl && statusPill && statusPill.contains(tokEl) ? statusPill : null);
  const overlayTop = overlay.getBoundingClientRect().top;
  return {
    mobileLayer: document.body.classList.contains('mobile-layer'),
    docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    overlayTop,
    modal: rect(modal),
    title: rect(title),
    head: rect(head),
    heading: rect(heading),
    headCenterPresent: !!headCenter,
    headCenterChildren: headCenter ? [...headCenter.children].map((c) => c.id || c.className) : [],
    statsHostClass: statsHost ? String(statsHost.className) : null,
    statsInStatusChip: !!(statusChipEl && tokEl && diffEl && statusChipEl.contains(tokEl) && statusChipEl.contains(diffEl)),
    statsInStatusPill: !!(statusPill && tokEl && diffEl && statusPill.contains(tokEl) && statusPill.contains(diffEl)),
    separateStatsCapsules: overlay.querySelectorAll('#bgagent-stats, .bgagent-live-capsule').length,
    bottomText: (bar?.textContent || '').trim(),
    bottomBar: rect(bar),
    bottomPill: rect(pill),
    pillOverflow: pill ? getComputedStyle(pill).overflow : null,
    statusChip: rect(statusChipEl),
    statusChipChildren: statusChipEl ? [...statusChipEl.children].map((c) => c.id || c.className) : [],
    statusText: rect(q('#bgagent-status-text')),
    thinkChip: rect(q('#bgagent-think-chip')),
    modelChip: rect(q('#bgagent-model-chip')),
    modelChipText: rect(q('#bgagent-model-chip .bgagent-model-chip-text')),
    modelChipTitle: q('#bgagent-model-chip')?.title || '',
    turnActions: rect(q('#bgagent-turn-actions')),
    statusPill: statusPill ? rect(statusPill) : null,
    statusPillChildren: statusPill ? [...statusPill.children].map((c) => c.id || c.className) : [],
    statusPillParent: statusPill?.parentElement?.className || '',
    headingChildren: heading ? [...heading.children].map((c) => c.id || c.className) : [],
    chat: rect(chat),
    chatPaddingTop: chat ? parseFloat(getComputedStyle(chat).paddingTop) : 0,
    chatScrollTop: chat ? chat.scrollTop : 0,
    headBottom: head ? head.getBoundingClientRect().bottom - overlayTop : null,
    titleBottom: title ? title.getBoundingClientRect().bottom - overlayTop : null,
    flipChars: statsHost ? statsHost.querySelectorAll('.nf-dc-flip-char').length : 0,
    statDiffText: (diffEl?.textContent || '').trim(),
    statTokText: (tokEl?.textContent || '').trim(),
    statDiff: rect(diffEl),
    statTok: rect(tokEl),
    statDiffDisplay: diffEl ? getComputedStyle(diffEl).display : null,
    statTokDisplay: tokEl ? getComputedStyle(tokEl).display : null,
  };
};

// 底部让位读数：滚到底后量「内容区底垫 / 实测预留 / 底栏几何 / 最后一个内容节点」。
// 底栏层清单与 js/mobile/bottomChrome.js 的 BGAGENT_BOTTOM_CHROME 同源（并集取最靠上的层）。
const BOTTOM_READ = () => {
  const overlay = document.querySelector('.bgagent-overlay');
  if (!overlay) return null;
  const chat = overlay.querySelector('.flow-agent-chat');
  if (!chat) return null;
  const cs = getComputedStyle(chat);
  const chatRect = chat.getBoundingClientRect();
  const num = (v) => (Number.isFinite(v) ? +v.toFixed(2) : null);
  const SCAFFOLD = '.history-loader, .history-end, .history-page, .flow-history-loader, .flow-history-end';
  const kids = [...chat.children].filter((el) => {
    if (el.matches(SCAFFOLD)) return false;
    return el.getBoundingClientRect().height > 0;
  });
  const last = kids[kids.length - 1] || null;
  const lastRect = last ? last.getBoundingClientRect() : null;
  const layers = [];
  let chromeTop = Infinity;
  for (const sel of ['#bgagent-bottom-bar', '.bgagent-stop-fab', '#bgagent-footer']) {
    const el = overlay.querySelector(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height <= 0) continue;
    layers.push({ sel, top: num(r.top), bottom: num(r.bottom), h: num(r.height) });
    if (r.top < chromeTop) chromeTop = r.top;
  }
  const bar = overlay.querySelector('#bgagent-bottom-bar');
  const barRect = bar ? bar.getBoundingClientRect() : null;
  const title = overlay.querySelector('.bgagent-title-capsule') || overlay.querySelector('.bgagent-mobile-title');
  const pill = overlay.querySelector('.bgagent-status-pill');
  const capBottom = pill ? pill.getBoundingClientRect().bottom : (title ? title.getBoundingClientRect().bottom : chatRect.top);
  const bubbles = [...chat.querySelectorAll('.bubble')]
    .filter((b) => b.getBoundingClientRect().height > 20)
    .map((b, i) => { const r = b.getBoundingClientRect(); return { i, top: num(r.top), bottom: num(r.bottom), text: (b.textContent || '').trim().slice(0, 24) }; })
    .filter((b) => b.bottom > chatRect.top && b.top < capBottom + 1);
  const crossing = bubbles.filter((b) => b.top < capBottom - 1 && b.bottom > capBottom + 1);
  return {
    mobileLayer: document.body.classList.contains('mobile-layer'),
    reserve: num(parseFloat(cs.getPropertyValue('--bgagent-chat-reserve'))),
    padBottom: num(parseFloat(cs.paddingBottom)),
    scrollPadBottom: num(parseFloat(cs.scrollPaddingBottom)),
    chat: {
      top: num(chatRect.top), bottom: num(chatRect.bottom), h: num(chatRect.height),
      clientH: chat.clientHeight, scrollH: chat.scrollHeight,
      scrollTop: num(chat.scrollTop), maxScroll: num(chat.scrollHeight - chat.clientHeight),
    },
    bar: barRect ? { top: num(barRect.top), bottom: num(barRect.bottom), h: num(barRect.height) } : null,
    layers,
    chromeTop: chromeTop === Infinity ? null : num(chromeTop),
    chromeH: chromeTop === Infinity ? 0 : num(chatRect.bottom - chromeTop),
    last: last ? {
      tag: last.tagName,
      cls: String(last.className.baseVal ?? last.className).slice(0, 60),
      top: num(lastRect.top), bottom: num(lastRect.bottom),
      text: (last.textContent || '').trim().slice(0, 80),
    } : null,
    gap: lastRect && chromeTop !== Infinity ? num(chromeTop - lastRect.bottom) : null,
    contentKids: kids.length,
    capBottom: num(capBottom),
    topBubbles: bubbles,
    crossing,
  };
};

const COMPOSER_READ = () => {
  const r = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: +b.left.toFixed(2), y: +b.top.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2),
      right: +b.right.toFixed(2), bottom: +b.bottom.toFixed(2),
      text: (el.textContent || '').trim(), title: el.title || '',
      scrollW: el.scrollWidth, clientW: el.clientWidth,
      overflow: cs.overflow, textOverflow: cs.textOverflow, whiteSpace: cs.whiteSpace,
      pad: cs.padding, border: cs.borderWidth, kids: [...el.children].map((c) => {
        const cb = c.getBoundingClientRect();
        return { cls: String(c.className.baseVal ?? c.className), w: +cb.width.toFixed(2), x: +cb.left.toFixed(2), r: +cb.right.toFixed(2) };
      }),
    };
  };
  const hitInfo = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const h = document.elementFromPoint(Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2));
    return h ? { tag: h.tagName, id: h.id, cls: String(h.className.baseVal ?? h.className).slice(0, 80) } : null;
  };
  const hit = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const b = el.getBoundingClientRect();
    const h = document.elementFromPoint(Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2));
    return !!h && (h === el || el.contains(h) || h.contains(el));
  };
  const chips = document.querySelector('.composer-chips');
  const cb = chips ? chips.getBoundingClientRect() : null;
  return {
    mobileLayer: document.body.classList.contains('mobile-layer'),
    chips: cb ? { x: cb.left, right: cb.right, y: cb.top, bottom: cb.bottom } : null,
    status: r('#composer-status-chip'),
    safety: r('#composer-safety-chip'),
    think: r('#composer-think-chip'),
    model: r('#composer-model-chip'),
    modelText: r('#composer-model-chip .composer-model-chip-text'),
    hit: {
      safety: hit('#composer-safety-chip'),
      think: hit('#composer-think-chip'),
      model: hit('#composer-model-chip'),
    },
    hitInfo: {
      safety: hitInfo('#composer-safety-chip'),
      think: hitInfo('#composer-think-chip'),
      model: hitInfo('#composer-model-chip'),
    },
  };
};

function parseDurationSec(text) {
  const s = String(text || '').replace(/^.*·\s*/, '').trim();
  let m = /^(\d+)h\s+(\d+)m$/.exec(s);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60;
  m = /^(\d+)m\s+(\d+)s$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d+)s$/.exec(s);
  if (m) return Number(m[1]);
  m = /^(\d+)h\s+(\d+)m\s+(\d+)s$/.exec(s);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return null;
}

async function openPopup(page, name = AGENT) {
  await page.evaluate(async ([sid, nm]) => {
    const m = await import('/js/bgAgentPopup.js');
    m.openStepPopup(sid, nm, nm);
  }, [SID, name]);
  await page.waitForSelector('.bgagent-overlay .flow-agent-chat', { timeout: 15000 });
  await page.waitForTimeout(600);
}

async function runViewport(browser, { name, width, height, colorScheme }) {
  const tag = `${name}-${colorScheme}`;
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme, deviceScaleFactor: 1, hasTouch: width < 700, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text().slice(0, 200)); });
  page.on('response', (r) => { if (r.status() === 404) errors.push('404: ' + new URL(r.url()).pathname); });
  await boot(page);

  // 长模型名先把夹具摆好（验证底栏不被挤爆 + 主输入框胶囊限宽）。
  await page.evaluate((longRef) => {
    localStorage.setItem('stand_theme', 'light');
  }, LONG_MODEL).catch(() => {});

  // ── A. 主输入框胶囊（长模型名不挤权限/思考胶囊）──────────────────────
  await page.waitForFunction(() => !!document.querySelector('#composer-model-chip'), null, { timeout: 8000 }).catch(() => {});
  if (!(await page.$('#composer-model-chip'))) {
    await page.evaluate(async () => {
      const m = await import('/js/composerCapsules.js');
      m.initComposerCapsules();
    });
  }
  const composerBefore = await page.evaluate(COMPOSER_READ);
  await page.evaluate(async (longRef) => {
    const s = (await import('/js/state.js')).default;
    if (!s.sessionModelSelections) s.sessionModelSelections = {};
    s.sessionModelSelections[s.activeSessionId] = longRef;
    if (!Array.isArray(s.allModelRefs)) s.allModelRefs = [];
    s.allModelRefs = [longRef];
    window.dispatchEvent(new CustomEvent('nebflow-session-change', { detail: { sessionId: s.activeSessionId } }));
    window.__composerCapsules?.().refresh?.();
  }, LONG_MODEL);
  await page.waitForTimeout(300);
  const composerAfter = await page.evaluate(COMPOSER_READ);
  const cTag = `[${tag}]`;

  if (composerAfter?.model) {
    ok(`${cTag} 主输入框：模型名限宽 ≤168px（长名不无限撑开）`,
      composerAfter.model.w <= 168.5,
      JSON.stringify({ modelW: composerAfter.model.w }));
    ok(`${cTag} 主输入框：模型名超出省略可读（ellipsis + title 全文）`,
      composerAfter.modelText && composerAfter.modelText.textOverflow === 'ellipsis'
        && composerAfter.modelText.scrollW > composerAfter.modelText.clientW
        && composerAfter.model.title.includes('very-long-model-name'),
      JSON.stringify({ textOverflow: composerAfter.modelText?.textOverflow, scrollW: composerAfter.modelText?.scrollW, clientW: composerAfter.modelText?.clientW, title: composerAfter.model.title }));
    const sameW = (a, b) => a && b && Math.abs(a.w - b.w) <= 0.6 && Math.abs(a.h - b.h) <= 0.6;
    ok(`${cTag} 主输入框：权限胶囊不被模型名挤压（宽不变/文案不裁）`,
      composerBefore?.safety && composerAfter.safety
        && sameW(composerBefore.safety, composerAfter.safety)
        && composerAfter.safety.scrollW <= composerAfter.safety.clientW + 4.5
        && (composerAfter.mobileLayer || composerAfter.hit.safety === true),
      JSON.stringify({ before: composerBefore?.safety?.w, after: composerAfter.safety?.w, sw: composerAfter.safety?.scrollW, cw: composerAfter.safety?.clientW, hit: composerAfter.hit.safety, kids: composerAfter.safety.kids, pad: composerAfter.safety.pad, border: composerAfter.safety.border, info: composerAfter.hitInfo.safety }));
    ok(`${cTag} 主输入框：思考胶囊不被模型名挤压（宽不变/文案不裁）`,
      composerBefore?.think && composerAfter.think
        && sameW(composerBefore.think, composerAfter.think)
        && composerAfter.think.scrollW <= composerAfter.think.clientW + 4.5
        && (composerAfter.mobileLayer || composerAfter.hit.think === true),
      JSON.stringify({ before: composerBefore?.think?.w, after: composerAfter.think?.w, sw: composerAfter.think?.scrollW, cw: composerAfter.think?.clientW, hit: composerAfter.hit.think, kids: composerAfter.think.kids, pad: composerAfter.think.pad, border: composerAfter.think.border, info: composerAfter.hitInfo.think }));
    const noOverlap = composerAfter.safety.right <= composerAfter.think.x + 0.5
      && composerAfter.think.right <= composerAfter.model.x + 0.5
      && composerAfter.model.x >= 0 && composerAfter.model.right <= composerAfter.chips.right + 0.5;
    ok(`${cTag} 主输入框：三枚胶囊无重叠且在胶囊带内（可点）`,
      noOverlap && (composerAfter.mobileLayer || composerAfter.hit.model === true),
      JSON.stringify({ safetyR: composerAfter.safety.right, thinkX: composerAfter.think.x, thinkR: composerAfter.think.right, modelX: composerAfter.model.x, modelR: composerAfter.model.right, chipsR: composerAfter.chips.right, hitModel: composerAfter.hit.model, hitInfo: composerAfter.hitInfo }));
  } else {
    ok(`${cTag} 主输入框胶囊存在`, false, 'composer-model-chip missing');
  }

  // ── B. Delegate 会话弹窗（顶部回滚单行原高度 + 悬浮设计 + diff/token 并入运行中胶囊）──
  await page.evaluate(async ([longRef, sid]) => {
    const s = (await import('/js/state.js')).default;
    if (!s.sessionModelSelections) s.sessionModelSelections = {};
    s.sessionModelSelections[sid] = longRef;
  }, [LONG_MODEL, SID]);
  await openPopup(page);
  // 进入运行态（真实 agentStart 帧）：状态胶囊走表 + 终止钮在场（底部条最挤的形态）。
  await inject(page, { type: 'agentStart', sessionId: ROOT_SID, nodeSessionId: SID, name: AGENT, taskDescription: '验证 delegate 实时统计与顶部悬浮设计' });
  await page.waitForFunction(() => {
    const tok = document.querySelector('#bgagent-stat-tokens');
    const host = tok && (tok.closest('#bgagent-status-chip') || tok.closest('.bgagent-status-pill'));
    return !!(host && host.contains(tok) && (tok.textContent || '').trim().length > 0);
  }, null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  const pop = await page.evaluate(POPUP_READ);

  ok(`${cTag} 无独立统计小胶囊（#5167 复核：不再另起一枚胶囊）`,
    pop && pop.separateStatsCapsules === 0 && !pop.headCenterPresent,
    JSON.stringify({ separate: pop?.separateStatsCapsules, headCenter: pop?.headCenterPresent, children: pop?.headCenterChildren }));

  ok(`${cTag} 实时 diff+token 并入「运行中」胶囊（同一颗胶囊内）`,
    pop && (pop.mobileLayer
      ? (pop.statsInStatusPill && /tok/.test(pop.statusPill?.text || '') && /·\s*\d+s/.test(pop.statusPill?.text || '')
        && pop.statusPillChildren.includes('bgagent-stat-diff') && pop.statusPillChildren.includes('bgagent-stat-tokens'))
      : (pop.statsInStatusChip && /tok/.test(pop.statusChip?.text || '') && /·\s*\d+s/.test(pop.statusChip?.text || '')
        && pop.statusChipChildren.includes('bgagent-stat-diff') && pop.statusChipChildren.includes('bgagent-stat-tokens'))),
    JSON.stringify({ mobile: pop?.mobileLayer, chip: pop?.statusChip && { text: pop.statusChip.text, kids: pop.statusChipChildren }, pill: pop?.statusPill && { text: pop.statusPill.text, kids: pop.statusPillChildren } }));

  // 顶部标题恢复原样式：单行、原高度（桌面 nowrap/ellipsis；手机固定 48px 单行，
  // 收边用 clip：mobile-chrome-spec R3 与 noclip 闸禁止手机标题声明 ellipsis）。
  const titleSingleLine = pop && pop.title && pop.title.whiteSpace === 'nowrap'
    && pop.title.textOverflow === (pop.mobileLayer ? 'clip' : 'ellipsis') && pop.title.overflow === 'hidden';
  ok(`${cTag} 顶部标题回滚为单行原高度（不折行、不撑高头部）`,
    titleSingleLine && pop.title.text.includes('0123456789')
      && (pop.mobileLayer ? Math.abs(pop.title.h - 48) <= 1.5 : pop.title.h <= 44)
      && (pop.mobileLayer ? pop.headingChildren.length === 2 && pop.headingChildren.some((c) => c === 'bgagent-status-pill') : true),
    JSON.stringify({ ws: pop?.title?.whiteSpace, ov: pop?.title?.overflow, to: pop?.title?.textOverflow, h: pop?.title?.h, mobile: pop?.mobileLayer, headKids: pop?.headingChildren }));

  // 悬浮设计：顶带是透明 absolute 浮层、pointer-events none；聊天滚动体通顶，静止首条让位，
  // 向上滚动时内容可从胶囊下方穿过（不被裁切/不被推高）。
  ok(`${cTag} 悬浮顶带：透明 absolute 浮层（内容层可穿过）`,
    pop && pop.head
      && pop.head.position === 'absolute'
      && pop.head.pointerEvents === 'none'
      && /rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(pop.head.background || '')
      && pop.head.overflow === 'visible'
      && pop.chat && pop.modal && Math.abs(pop.chat.y - pop.modal.y) <= 1.5
      && (pop.chat.y + pop.chatPaddingTop) >= pop.headBottom + 2,
    JSON.stringify({ pos: pop?.head?.position, pe: pop?.head?.pointerEvents, bg: pop?.head?.background, ov: pop?.head?.overflow, chatY: pop?.chat?.y, modalY: pop?.modal?.y, pad: pop?.chatPaddingTop, headBottom: pop?.headBottom }));

  // 滚动内容穿过胶囊下方（真实滚动后测量+截图；floating shots 在下方截图段产出）。
  const floating = await page.evaluate(() => {
    const overlay = document.querySelector('.bgagent-overlay');
    const chat = overlay.querySelector('.flow-agent-chat');
    const head = overlay.querySelector('.bgagent-mobile-heading') || overlay.querySelector('.bgagent-floating-header');
    const title = overlay.querySelector('.bgagent-title-capsule') || overlay.querySelector('.bgagent-mobile-title');
    const pill = overlay.querySelector('.bgagent-status-pill');
    const capBottom = pill ? pill.getBoundingClientRect().bottom : title.getBoundingClientRect().bottom;
    const bubbles = [...chat.querySelectorAll('.bubble')].filter((b) => b.getBoundingClientRect().height > 20);
    const target = bubbles[Math.min(3, bubbles.length - 1)];
    if (!target) return { ok: false, reason: 'no bubble' };
    const chatRect = chat.getBoundingClientRect();
    const targetTopContent = target.getBoundingClientRect().top - chatRect.top + chat.scrollTop;
    chat.scrollTop = Math.max(0, targetTopContent - (capBottom - chatRect.top - 26));
    const b = target.getBoundingClientRect();
    const hb = head.getBoundingClientRect();
    return {
      scrollTop: chat.scrollTop,
      capBottom: +capBottom.toFixed(2),
      bubble: { top: +b.top.toFixed(2), bottom: +b.bottom.toFixed(2), text: (target.textContent || '').slice(0, 40) },
      headBottom: +hb.bottom.toFixed(2),
      headBg: getComputedStyle(head).backgroundColor,
      headOverflow: getComputedStyle(head).overflow,
      scrollable: chat.scrollHeight > chat.clientHeight + 10,
      passesUnderCapsule: b.top < capBottom - 1 && b.bottom > capBottom + 1,
    };
  });
  await page.waitForTimeout(160);
  ok(`${cTag} 悬浮效果：向上滚动时内容从胶囊底部穿过（不被裁切）`,
    floating && floating.scrollable && floating.passesUnderCapsule && floating.headBg === 'rgba(0, 0, 0, 0)' && floating.headOverflow === 'visible',
    JSON.stringify(floating));
  await page.evaluate(() => { const c = document.querySelector('.bgagent-overlay .flow-agent-chat'); if (c) c.scrollTop = 0; });

  ok(`${cTag} 胶囊读数 tabular-nums 且未溢出`,
    pop && (pop.mobileLayer ? pop.statusPill : pop.statusChip)
      && /tabular-nums/.test((pop.mobileLayer ? pop.statusPill : pop.statusChip).fontVariantNumeric || '')
      && (pop.mobileLayer
        ? (pop.statusPill.scrollW <= pop.statusPill.clientW + 1
          && pop.statusPill.overflow !== 'hidden'
          && pop.statTok && pop.statTok.right <= pop.statusPill.right + 0.5
          && (!pop.statDiffText || (pop.statDiff && pop.statDiff.right <= pop.statusPill.right + 0.5 && pop.statDiff.x >= pop.statusPill.x - 0.5)))
        : (pop.statusChip.scrollW <= pop.statusChip.clientW + 1
          && pop.statTok && pop.statTok.right <= pop.statusChip.right + 0.5
          && (!pop.statDiffText || (pop.statDiff && pop.statDiff.right <= pop.statusChip.right + 0.5)))),
    JSON.stringify({ host: pop?.mobileLayer ? pop?.statusPill && { w: pop.statusPill.w, sw: pop.statusPill.scrollW, cw: pop.statusPill.clientW, ov: pop.statusPill.overflow, fvn: pop.statusPill.fontVariantNumeric } : pop?.statusChip && { w: pop.statusChip.w, sw: pop.statusChip.scrollW, cw: pop.statusChip.clientW, fvn: pop.statusChip.fontVariantNumeric }, diff: pop?.statDiff && { x: pop.statDiff.x, r: pop.statDiff.right }, tok: pop?.statTok && { x: pop.statTok.x, r: pop.statTok.right } }));

  ok(`${cTag} 弹窗底栏状态/思考/模型胶囊完整可点不挤压（长模型名只收模型）`,
    pop && pop.statusChip && pop.thinkChip && pop.modelChip
      && pop.statusChip.scrollW <= pop.statusChip.clientW + 1
      && pop.thinkChip.scrollW <= pop.thinkChip.clientW + 4.5
      && pop.modelChip.w <= (pop.mobileLayer ? 120.5 : 184.5)
      && pop.modelChipText && pop.modelChipText.textOverflow === 'ellipsis'
      && pop.modelChipTitle.includes('very-long-model-name')
      && pop.bottomPill.scrollW <= pop.bottomPill.clientW + 1
      && pop.pillOverflow !== 'hidden'
      && pop.statusChip.right <= pop.thinkChip.x + 0.5
      && pop.thinkChip.right <= pop.modelChip.x + 0.5
      && pop.turnActions && pop.turnActions.w > 0,
    JSON.stringify({ status: pop?.statusChip && { w: pop.statusChip.w, sw: pop.statusChip.scrollW, cw: pop.statusChip.clientW, x: pop.statusChip.x, r: pop.statusChip.right }, think: pop?.thinkChip && { w: pop.thinkChip.w, sw: pop.thinkChip.scrollW, cw: pop.thinkChip.clientW, x: pop.thinkChip.x, r: pop.thinkChip.right }, model: pop?.modelChip && { w: pop.modelChip.w, x: pop.modelChip.x, r: pop.modelChip.right }, modelText: pop?.modelChipText && { sw: pop.modelChipText.scrollW, cw: pop.modelChipText.clientW, to: pop.modelChipText.textOverflow }, pill: pop?.bottomPill && { sw: pop.bottomPill.scrollW, cw: pop.bottomPill.clientW, ov: pop.pillOverflow }, turn: pop?.turnActions && pop.turnActions.w }));
  if (pop.mobileLayer) {
    ok(`${cTag} 手机弹窗：标题（单行）→ 状态+读数胶囊同列（状态胶囊在 heading 内）`,
      pop.headingChildren.some((c) => c.includes('bgagent-mobile-title'))
        && pop.headingChildren.some((c) => c === 'bgagent-status-pill')
        && pop.headingChildren.length === 2
        && pop.statusPill && pop.statusPillParent.includes('bgagent-mobile-heading')
        && pop.statusPill.y >= pop.title.bottom - 0.5,
      JSON.stringify({ children: pop.headingChildren, pill: pop.statusPill && { y: pop.statusPill.y, bottom: pop.statusPill.bottom, parent: pop.statusPillParent }, titleBottom: pop.title?.bottom }));
  }
  ok(`${cTag} 弹窗无横向溢出`, pop && pop.docOverflow === false);

  // 实时统计：初始值来自卡片（7500 tok），usageUpdate 逐轮累计、toolEnd 本地 diff、
  // server diff 优先、帧合并（60 连发只落少量 DOM 变更）。
  const initial = await page.evaluate(() => {
    const tok = document.querySelector('#bgagent-stat-tokens');
    const diff = document.querySelector('#bgagent-stat-diff');
    const host = tok && (tok.closest('#bgagent-status-chip') || tok.closest('.bgagent-status-pill'));
    return {
      tok: (tok?.textContent || '').trim(),
      diff: (diff?.textContent || '').trim(),
      inHost: !!(host && tok && diff && host.contains(tok) && host.contains(diff)),
      diffDisplay: diff ? getComputedStyle(diff).display : null,
      tokDisplay: tok ? getComputedStyle(tok).display : null,
    };
  });
  ok(`${cTag} 实时统计初值来自卡片（7500 -> 7.5k tok，diff 缺失时 :empty 隐藏）`,
    initial.tok === '7.5k tok' && initial.diff === '' && initial.inHost && initial.tokDisplay !== 'none' && initial.diffDisplay === 'none',
    JSON.stringify(initial));

  await inject(page, { type: 'usageUpdate', sessionId: ROOT_SID, nodeSessionId: SID, inputTokens: 1200, outputTokens: 300, model: LONG_MODEL });
  await page.waitForFunction(() => (document.querySelector('#bgagent-stat-tokens')?.textContent || '').trim() === '9k tok', null, { timeout: 3000 }).catch(() => {});
  await inject(page, { type: 'agentToolEnd', sessionId: ROOT_SID, nodeSessionId: SID, label: 'Edit', summary: 'Updated foo.js', content: 'OK:UPDATED foo.js, 12 added, 3 removed\n@@ -1,3 +1,12 @@\n+line', isError: false, input: { file_path: 'src/foo.js' } });
  await inject(page, { type: 'agentToolEnd', sessionId: ROOT_SID, nodeSessionId: SID, label: 'Write', summary: 'Created bar.js', content: 'OK:CREATED bar.js, 5 lines\n@@ -0,0 +1,5 @@\n+a', isError: false, input: { file_path: 'src/bar.js' } });
  await page.waitForFunction(() => (document.querySelector('#bgagent-stat-diff')?.textContent || '').trim().includes('+17'), null, { timeout: 3000 }).catch(() => {});
  const afterLive = await page.evaluate(() => {
    const tok = document.querySelector('#bgagent-stat-tokens');
    const host = tok && (tok.closest('#bgagent-status-chip') || tok.closest('.bgagent-status-pill'));
    return {
      tok: (tok?.textContent || '').trim(),
      diff: (document.querySelector('#bgagent-stat-diff')?.textContent || '').trim(),
      flip: host ? host.querySelectorAll('.nf-dc-flip-char').length : 0,
    };
  });
  ok(`${cTag} 实时累计：usageUpdate 逐轮累计 + toolEnd 本地 diff 实时可见`,
    afterLive.tok === '9k tok' && /\+17/.test(afterLive.diff) && /-3/.test(afterLive.diff) && afterLive.flip > 0,
    JSON.stringify(afterLive));

  await inject(page, { type: 'delegateStatsUpdate', sessionId: ROOT_SID, nodeSessionId: SID, diffStats: { additions: 42, deletions: 9, files: 4 }, tokenUsage: { inputTokens: 8000, outputTokens: 2000, totalTokens: 10000, rounds: 5 } });
  await inject(page, { type: 'agentToolEnd', sessionId: ROOT_SID, nodeSessionId: SID, label: 'Edit', summary: 'Updated baz.js', content: 'OK:UPDATED baz.js, 5 added, 1 removed', isError: false, input: { file_path: 'src/baz.js' } });
  await page.waitForFunction(() => (document.querySelector('#bgagent-stat-tokens')?.textContent || '').trim() === '10k tok', null, { timeout: 3000 }).catch(() => {});
  const afterServer = await page.evaluate(() => ({
    tok: (document.querySelector('#bgagent-stat-tokens')?.textContent || '').trim(),
    diff: (document.querySelector('#bgagent-stat-diff')?.textContent || '').trim(),
  }));
  ok(`${cTag} 实时累计：server diffStats/tokenUsage 累计值优先（本地 diff 不再覆盖）`,
    afterServer.tok === '10k tok' && /\+42/.test(afterServer.diff) && /-9/.test(afterServer.diff),
    JSON.stringify(afterServer));

  const burst = await page.evaluate(async (sid) => {
    const s = (await import('/js/state.js')).default;
    const host = document.querySelector('#bgagent-status-chip')?.querySelector('#bgagent-stat-tokens')
      ? document.querySelector('#bgagent-status-chip')
      : document.querySelector('.bgagent-status-pill');
    const tokEl = document.querySelector('#bgagent-stat-tokens');
    const diffEl = document.querySelector('#bgagent-stat-diff');
    let records = 0;
    const obs = new MutationObserver((rs) => { records += rs.length; });
    obs.observe(tokEl, { childList: true, characterData: true, subtree: true, attributes: true });
    obs.observe(diffEl, { childList: true, characterData: true, subtree: true, attributes: true });
    for (let i = 0; i < 60; i++) {
      s.ws.onmessage({
        data: JSON.stringify({
          type: 'delegateStatsUpdate', nodeSessionId: sid,
          tokenUsage: { inputTokens: 30000 + i * 777, outputTokens: 5000, totalTokens: 35000 + i * 777, rounds: 20 + i },
          diffStats: { additions: 100 + i, deletions: 10 + i, files: 3 },
        }),
      });
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 60));
    obs.disconnect();
    return {
      records,
      inHost: !!(host && host.contains(tokEl) && host.contains(diffEl)),
      tok: (tokEl.textContent || '').trim(),
      diff: (diffEl.textContent || '').trim(),
    };
  }, SID);
  ok(`${cTag} 帧合并：60 连发事件只落少量 DOM 变更且最终值正确`,
    burst.records > 0 && burst.records <= 45 && burst.inHost && burst.tok === '80.8k tok' && /\+159/.test(burst.diff) && /-69/.test(burst.diff),
    JSON.stringify(burst));

  const latency = await page.evaluate(async (sid) => {
    const s = (await import('/js/state.js')).default;
    const tokEl = document.querySelector('#bgagent-stat-tokens');
    const samples = [];
    let pending = null;
    const obs = new MutationObserver(() => {
      if (pending && tokEl.textContent !== pending.prev) {
        samples.push(+(performance.now() - pending.at).toFixed(2));
        pending = null;
      }
    });
    obs.observe(tokEl, { childList: true, characterData: true, subtree: true });
    for (let i = 0; i < 8; i++) {
      const at = performance.now();
      pending = { at, prev: tokEl.textContent };
      s.ws.onmessage({
        data: JSON.stringify({
          type: 'delegateStatsUpdate', nodeSessionId: sid,
          tokenUsage: { inputTokens: 40000 + i * 1200, outputTokens: 6000, totalTokens: 46000 + i * 1200, rounds: 40 + i },
        }),
      });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    obs.disconnect();
    return { samples, final: (tokEl.textContent || '').trim() };
  }, SID);
  const lats = latency.samples.slice().sort((a, b) => a - b);
  const med = lats.length ? lats[Math.floor(lats.length / 2)] : null;
  const max = lats.length ? lats[lats.length - 1] : null;
  ok(`${cTag} 事件→界面延迟：中位 ≤60ms 且最大 ≤160ms（8 样本）`,
    lats.length === 8 && med <= 60 && max <= 160,
    JSON.stringify({ median: med, max, samples: latency.samples, final: latency.final }));

  const pause = await page.evaluate(async (sid) => {
    const s = (await import('/js/state.js')).default;
    const tokEl = document.querySelector('#bgagent-stat-tokens');
    const before = tokEl.textContent;
    let paints = 0;
    const obs = new MutationObserver(() => { paints++; });
    obs.observe(tokEl, { childList: true, characterData: true, subtree: true });
    window.dispatchEvent(new Event('blur'));
    s.ws.onmessage({ data: JSON.stringify({ type: 'usageUpdate', nodeSessionId: sid, inputTokens: 5000, outputTokens: 1000 }) });
    await new Promise((r) => setTimeout(r, 250));
    const during = { paints, unchanged: tokEl.textContent === before };
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 80));
    obs.disconnect();
    return { during, after: (tokEl.textContent || '').trim() };
  }, SID);
  ok(`${cTag} 失焦暂停零渲染，聚焦一次性对齐最新值`,
    pause.during.paints === 0 && pause.during.unchanged === true && pause.after !== '',
    JSON.stringify(pause));

  // 耗时走字：对齐秒针，连续 +1 不跳秒；采样期间底部胶囊无布局抖动。
  const rectBefore = await page.evaluate(POPUP_READ);
  const elapsed = await page.evaluate(async (sel) => {
    const el = document.querySelector(sel);
    const samples = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 3200) {
      samples.push({ t: +(performance.now() - t0).toFixed(0), text: (el?.textContent || '').trim() });
      await new Promise((r) => setTimeout(r, 100));
    }
    return samples;
  }, pop.mobileLayer ? '.bgagent-pill-dur' : '#bgagent-status-text');
  const rectAfter = await page.evaluate(POPUP_READ);
  const parsed = elapsed.map((s) => ({ t: s.t, raw: s.text, sec: parseDurationSec(s.text) })).filter((s) => s.sec != null);
  const changes = [];
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i].sec !== parsed[i - 1].sec) changes.push({ t: parsed[i].t, from: parsed[i - 1].sec, to: parsed[i].sec });
  }
  const secDeltas = changes.map((c) => c.to - c.from);
  const intervals = changes.slice(1).map((c, i) => c.t - changes[i].t);
  const medInt = intervals.length ? [...intervals].sort((a, b) => a - b)[Math.floor(intervals.length / 2)] : null;
  ok(`${cTag} 耗时读数逐秒连续 +1（3.2s 内 ≥2 次变化、无跳秒）`,
    parsed.length > 10 && changes.length >= 2 && secDeltas.every((d) => d >= 1 && d <= 2)
      && (medInt == null || (medInt >= 800 && medInt <= 1250)),
    JSON.stringify({ sampleCount: parsed.length, changes, secDeltas, intervals, medInt }));
  const chipStable = (a, b) => {
    if (!a || !b) return false;
    const d = (k) => Math.abs((a[k] || 0) - (b[k] || 0));
    return d('x') <= 0.5 && d('y') <= 0.5 && d('w') <= 0.5 && d('h') <= 0.5;
  };
  ok(`${cTag} 耗时走字不带动布局抖动（状态/思考/模型胶囊矩形不变）`,
    chipStable(rectBefore.statusChip, rectAfter.statusChip)
      && chipStable(rectBefore.thinkChip, rectAfter.thinkChip)
      && chipStable(rectBefore.modelChip, rectAfter.modelChip)
      && (pop.mobileLayer ? chipStable(rectBefore.statusPill, rectAfter.statusPill) : true),
    JSON.stringify({ statusChip: [rectBefore.statusChip?.w, rectAfter.statusChip?.w, rectBefore.statusChip?.x, rectAfter.statusChip?.x], statusPill: [rectBefore.statusPill?.w, rectAfter.statusPill?.w, rectBefore.statusPill?.x, rectAfter.statusPill?.x], think: [rectBefore.thinkChip?.x, rectAfter.thinkChip?.x], model: [rectBefore.modelChip?.x, rectAfter.modelChip?.x] }));

  // ── 底部让位（#5167 复核）：滚到底时最后一条消息 / 最后一行工具结果完整露在
  // 悬浮底栏之上；内容区底垫 ≥ 底栏实测高（含安全区）；新消息到达仍按让位后的
  // 底边判贴底。截图的两种形态都从这里滚到底后拍（末行必须完整可见）。
  await page.evaluate(() => {
    const c = document.querySelector('.bgagent-overlay .flow-agent-chat');
    if (c) c.scrollTop = c.scrollHeight;
  });
  await page.waitForTimeout(220);
  const bottom = await page.evaluate(BOTTOM_READ);
  if (bottom) bottomReadings.push({ tag, phase: 'bottom', ...bottom });
  ok(`${cTag} 底部让位：内容区底垫/实测预留 ≥ 悬浮底栏高（含安全区）`,
    bottom && bottom.bar && bottom.last
      && bottom.chromeH >= bottom.bar.h - 0.5
      && bottom.reserve >= bottom.chromeH - 0.5
      && bottom.padBottom >= bottom.chromeH - 0.5
      && bottom.scrollPadBottom >= bottom.chromeH - 0.5
      && bottom.reserve >= bottom.bar.h - 0.5
      && bottom.padBottom >= bottom.bar.h - 0.5,
    JSON.stringify(bottom && { reserve: bottom.reserve, padBottom: bottom.padBottom, scrollPadBottom: bottom.scrollPadBottom, bar: bottom.bar, chromeTop: bottom.chromeTop, chromeH: bottom.chromeH, layers: bottom.layers }));
  ok(`${cTag} 滚到底：最后一个内容节点 bottom ≤ 底栏 top（末行完整可见）`,
    bottom && bottom.last
      && bottom.last.bottom <= bottom.chromeTop + 0.5
      && bottom.gap >= 0
      && bottom.chat.scrollTop >= bottom.chat.maxScroll - 1,
    JSON.stringify(bottom && { last: bottom.last, chromeTop: bottom.chromeTop, gap: bottom.gap, scrollTop: bottom.chat.scrollTop, maxScroll: bottom.chat.maxScroll }));

  // 新消息到达：「贴底」判定按让位后的底边（底栏上缘）算 ⇒ 仍在跟随，新末行自动贴底且完整可见。
  const prevKids = bottom ? bottom.contentKids : 0;
  await inject(page, { type: 'agentToolEnd', sessionId: ROOT_SID, nodeSessionId: SID, label: 'Read', summary: 'Checked bottom pin', content: 'OK:READ', isError: false, input: { file_path: 'README.md' } });
  await page.waitForFunction((n) => {
    const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
    if (!chat) return false;
    const kids = [...chat.children].filter((el) => !el.matches('.history-loader, .history-end, .history-page, .flow-history-loader, .flow-history-end') && el.getBoundingClientRect().height > 0);
    const last = kids[kids.length - 1];
    return kids.length > n && !!last && /Checked bottom pin/.test(last.textContent || '');
  }, prevKids, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(220);
  const pinned = await page.evaluate(BOTTOM_READ);
  if (pinned) bottomReadings.push({ tag, phase: 'pin', ...pinned });
  ok(`${cTag} 新消息到达：按让位后的底边仍判贴底（自动滚到底、新末行 bottom ≤ 底栏 top）`,
    pinned && pinned.last && /Checked bottom pin/.test(pinned.last.text || '')
      && pinned.last.bottom <= pinned.chromeTop + 0.5
      && pinned.chat.scrollTop >= pinned.chat.maxScroll - 1,
    JSON.stringify(pinned && { last: pinned.last, chromeTop: pinned.chromeTop, gap: pinned.gap, scrollTop: pinned.chat.scrollTop, maxScroll: pinned.chat.maxScroll, kids: pinned.contentKids }));

  // 让顶部气泡在底视图仍跨过胶囊底缘：floating 截图的「内容从胶囊下方穿过」语义
  // 与「底行完整可见」同框。再落一条零 diff 工具行把内容整体上移一行（不碰统计）。
  const prevKids2 = pinned ? pinned.contentKids : prevKids;
  await inject(page, { type: 'agentToolEnd', sessionId: ROOT_SID, nodeSessionId: SID, label: 'Read', summary: 'Verified bottom reserve', content: 'OK:VERIFIED', isError: false, input: { file_path: 'README.md' } });
  await page.waitForFunction((n) => {
    const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
    if (!chat) return false;
    const kids = [...chat.children].filter((el) => !el.matches('.history-loader, .history-end, .history-page, .flow-history-loader, .flow-history-end') && el.getBoundingClientRect().height > 0);
    const last = kids[kids.length - 1];
    return kids.length > n && !!last && /Verified bottom reserve/.test(last.textContent || '');
  }, prevKids2, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(220);
  const tuned = await page.evaluate(BOTTOM_READ);
  if (tuned) bottomReadings.push({ tag, phase: 'floating-bottom', ...tuned });
  ok(`${cTag} 底视图悬浮：顶部气泡跨胶囊底缘且底行完整露在底栏之上`,
    tuned && tuned.last && /Verified bottom reserve/.test(tuned.last.text || '')
      && tuned.crossing.length > 0
      && tuned.last.bottom <= tuned.chromeTop + 0.5
      && tuned.chat.scrollTop >= tuned.chat.maxScroll - 1,
    JSON.stringify(tuned && { crossing: tuned.crossing, capBottom: tuned.capBottom, last: tuned.last, chromeTop: tuned.chromeTop, gap: tuned.gap, scrollTop: tuned.chat.scrollTop, maxScroll: tuned.chat.maxScroll }));

  // 明暗前后截图（整页）：均滚到底拍摄（让最后一行完整露在悬浮底栏之上）。
  // popup = 底视图（单行标题 + 运行中胶囊 + 末行完整可见）；
  // floating = 悬浮顶带（内容在透明顶带/胶囊下方穿过）且底行完整可见。
  for (const theme of ['light', 'dark']) {
    await page.evaluate((th) => {
      document.documentElement.setAttribute('data-theme', th);
      const c = document.querySelector('.bgagent-overlay .flow-agent-chat');
      if (c) c.scrollTop = c.scrollHeight;
    }, theme);
    await page.waitForTimeout(180);
    const shot = join(SHOTS, `${TAG}-${tag}-${theme}-popup.png`);
    await page.screenshot({ path: shot });
    if (theme === colorScheme) {
      const shotC = join(SHOTS, `${TAG}-${tag}-${theme}-composer.png`);
      await page.screenshot({ path: shotC });
    }
    await page.evaluate(() => {
      const c = document.querySelector('.bgagent-overlay .flow-agent-chat');
      if (c) c.scrollTop = c.scrollHeight;
    });
    await page.waitForTimeout(160);
    const shotF = join(SHOTS, `${TAG}-${tag}-${theme}-floating.png`);
    await page.screenshot({ path: shotF });
    const shotRead = await page.evaluate(BOTTOM_READ);
    if (shotRead) bottomReadings.push({ tag, theme, phase: 'shot', ...shotRead });
    ok(`${cTag} 截图(${theme})：滚到底末行完整露在底栏之上且顶部仍穿胶囊`,
      shotRead && shotRead.last && shotRead.last.bottom <= shotRead.chromeTop + 0.5
        && shotRead.chat.scrollTop >= shotRead.chat.maxScroll - 1
        && shotRead.crossing.length > 0,
      JSON.stringify(shotRead && { last: shotRead.last, chromeTop: shotRead.chromeTop, gap: shotRead.gap, crossing: shotRead.crossing }));
  }

  await ctx.close();
  ok(`${cTag} 无页面错误`, errors.length === 0, errors.slice(0, 3).join(' | '));
}

// ── C. 主会话 delegate 内联横幅（#5165 流畅度）──────────────────────────────
async function runInlineBanner(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
  await boot(page);
  // 挂一张 delegate 卡片（真实 persistence 入口）。
  const content = [
    'Delegate task started in the background (task #101).',
    "Executor: Nebula; workspace: D:\\stand\\stand (project 'stand').",
    'It runs in session delegate-ui-inline with no project context and no memory.',
    'Quotable: {{delegate:delegate-ui-inline|横幅流畅验证}}',
    'Continuation address: "delegate:delegate-ui-inline".',
  ].join('\n');
  await page.evaluate(async ({ content }) => {
    const { restoreFromBackendHistory } = await import('/js/persistence.js');
    const state = (await import('/js/state.js')).default;
    state.activeSessionId = 'delegate-ui-root';
    await restoreFromBackendHistory([
      { type: 'user', content: '请观察横幅实时显示' },
      { type: 'tool', label: 'Delegate', summary: '横幅流畅验证', content, isError: false, input: JSON.stringify({ name: '横幅流畅验证', project: 'stand', task: '实时统计测试任务' }) },
    ], { sessionId: 'delegate-ui-root' });
  }, { content });
  const card = page.locator('.nf-delegate-card[data-delegate-id="delegate-ui-inline"]');
  await card.waitFor({ timeout: 8000 });
  await page.waitForTimeout(200);

  // 实时统计：连发 60 帧只落少量 DOM；统计帧不触碰 phase/status/name（不整卡重渲染）。
  const burst = await page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    const id = 'delegate-ui-inline';
    const cardEl = document.querySelector(`.nf-delegate-card[data-delegate-id="${id}"]`);
    const phase = cardEl.querySelector('.nf-dc-phase');
    const status = cardEl.querySelector('.nf-dc-status');
    const name = cardEl.querySelector('.nf-dc-name');
    const meta = cardEl.querySelector('.nf-dc-meta') || cardEl;
    let metaRecords = 0; let phaseRecords = 0; let statusRecords = 0; let nameRecords = 0;
    const obsMeta = new MutationObserver((rs) => { metaRecords += rs.length; });
    const obsPhase = new MutationObserver((rs) => { phaseRecords += rs.length; });
    const obsStatus = new MutationObserver((rs) => { statusRecords += rs.length; });
    const obsName = new MutationObserver((rs) => { nameRecords += rs.length; });
    obsMeta.observe(cardEl, { childList: true, characterData: true, subtree: true, attributes: true });
    obsPhase.observe(phase, { childList: true, characterData: true, subtree: true });
    obsStatus.observe(status, { childList: true, characterData: true, subtree: true });
    obsName.observe(name, { childList: true, characterData: true, subtree: true });
    const h0 = cardEl.getBoundingClientRect().height;
    for (let i = 0; i < 60; i++) {
      s.ws.onmessage({
        data: JSON.stringify({
          type: 'delegateStatsUpdate', nodeSessionId: id,
          tokenUsage: { inputTokens: 10000 + i * 900, outputTokens: 2000 + i * 210, totalTokens: 12000 + i * 1110, rounds: i + 1 },
          diffStats: { additions: 40 + i * 7, deletions: 5 + i, files: 1 + i },
        }),
      });
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 60));
    obsMeta.disconnect(); obsPhase.disconnect(); obsStatus.disconnect(); obsName.disconnect();
    const h1 = cardEl.getBoundingClientRect().height;
    return {
      metaRecords, phaseRecords, statusRecords, nameRecords,
      heightDelta: +(h1 - h0).toFixed(2),
      tok: (cardEl.querySelector('.nf-dc-tokens')?.textContent || '').trim(),
      add: (cardEl.querySelector('.nf-dc-diff-add')?.textContent || '').trim(),
      del: (cardEl.querySelector('.nf-dc-diff-del')?.textContent || '').trim(),
      flip: cardEl.querySelectorAll('.nf-dc-flip-char').length,
      tabular: getComputedStyle(cardEl.querySelector('.nf-dc-meta-right')).fontVariantNumeric,
    };
  });
  ok('[inline] 统计连发 60 帧：合并且只改 meta（phase/status/name 零触碰，不整卡重渲染）',
    burst.tok !== '' && /\+453/.test(burst.add) && /-64/.test(burst.del)
      && burst.phaseRecords === 0 && burst.statusRecords === 0 && burst.nameRecords === 0
      && burst.metaRecords > 0 && burst.metaRecords <= 120 && burst.flip > 0
      && /tabular-nums/.test(burst.tabular) && Math.abs(burst.heightDelta) <= 0.5,
    JSON.stringify(burst));

  // 耗时走字：对齐秒针 +1，卡片矩形不抖。
  const r0 = await card.evaluate((el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
  const elapsed = await page.evaluate(async () => {
    const el = document.querySelector('.nf-delegate-card[data-delegate-id="delegate-ui-inline"] .nf-dc-elapsed');
    const samples = []; const t0 = performance.now();
    while (performance.now() - t0 < 3200) {
      samples.push({ t: +(performance.now() - t0).toFixed(0), text: (el?.textContent || '').trim() });
      await new Promise((r) => setTimeout(r, 100));
    }
    return samples;
  });
  const r1 = await card.evaluate((el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
  const p = elapsed.map((s) => ({ t: s.t, sec: parseDurationSec(s.text), text: s.text })).filter((s) => s.sec != null);
  const changes = [];
  for (let i = 1; i < p.length; i++) if (p[i].sec !== p[i - 1].sec) changes.push({ t: p[i].t, from: p[i - 1].sec, to: p[i].sec });
  const deltas = changes.map((c) => c.to - c.from);
  const intervals = changes.slice(1).map((c, i) => c.t - changes[i].t);
  const medInt = intervals.length ? [...intervals].sort((a, b) => a - b)[Math.floor(intervals.length / 2)] : null;
  ok('[inline] 耗时逐秒连续 +1（无跳秒）且卡片布局不抖',
    p.length > 10 && changes.length >= 2 && deltas.every((d) => d >= 1 && d <= 2)
      && (medInt == null || (medInt >= 800 && medInt <= 1250))
      && Math.abs(r0.x - r1.x) <= 0.5 && Math.abs(r0.y - r1.y) <= 0.5 && Math.abs(r0.w - r1.w) <= 0.5 && Math.abs(r0.h - r1.h) <= 0.5,
    JSON.stringify({ changes, deltas, intervals, medInt, r0, r1 }));

  // 事件→界面延迟（内联卡）
  const lat = await page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    const id = 'delegate-ui-inline';
    const tokEl = document.querySelector(`.nf-delegate-card[data-delegate-id="${id}"] .nf-dc-tokens`);
    const samples = []; let pending = null;
    const obs = new MutationObserver(() => {
      if (pending && tokEl.textContent !== pending.prev) {
        samples.push(+(performance.now() - pending.at).toFixed(2));
        pending = null;
      }
    });
    obs.observe(tokEl, { childList: true, characterData: true, subtree: true });
    for (let i = 0; i < 8; i++) {
      const at = performance.now();
      pending = { at, prev: tokEl.textContent };
      s.ws.onmessage({ data: JSON.stringify({ type: 'usageUpdate', nodeSessionId: id, inputTokens: 1000 + i * 1300, outputTokens: 500, model: 'p/m' }) });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    obs.disconnect();
    return { samples, final: (tokEl.textContent || '').trim() };
  });
  const ls = lat.samples.slice().sort((a, b) => a - b);
  const lmed = ls.length ? ls[Math.floor(ls.length / 2)] : null;
  const lmax = ls.length ? ls[ls.length - 1] : null;
  ok('[inline] 事件→界面延迟：中位 ≤60ms 且最大 ≤160ms',
    ls.length === 8 && lmed <= 60 && lmax <= 160,
    JSON.stringify({ median: lmed, max: lmax, final: lat.final }));

  await ctx.close();
  ok('[inline] 无页面错误', errors.length === 0, errors.slice(0, 3).join(' | '));
}

const browser = await chromium.launch({ headless: true });
try {
  for (const vp of [
    { name: 'desktop', width: 1440, height: 900, colorScheme: 'light' },
    { name: 'desktop', width: 1440, height: 900, colorScheme: 'dark' },
    { name: 'mobile', width: 390, height: 844, colorScheme: 'light' },
    { name: 'mobile', width: 390, height: 844, colorScheme: 'dark' },
  ]) {
    try {
      await runViewport(browser, vp);
    } catch (err) {
      ok(`[${vp.name}-${vp.colorScheme}] 运行异常`, false, String(err && err.message || err).slice(0, 300));
    }
  }
  try {
    await runInlineBanner(browser);
  } catch (err) {
    ok('[inline] 运行异常', false, String(err && err.message || err).slice(0, 300));
  }
} finally {
  await browser.close();
}

writeFileSync(join(OUT, `${TAG}-readings.json`), JSON.stringify({ tag: TAG, webRoot: WEB_ROOT, failures, checks, bottomReadings }, null, 2));
console.log(`\n[${TAG}] ${failures === 0 ? 'ALL GREEN' : `${failures} FAIL`} — checks ${checks.length} → ${join(OUT, `${TAG}-readings.json`)}`);
process.exit(failures === 0 ? 0 : 1);
