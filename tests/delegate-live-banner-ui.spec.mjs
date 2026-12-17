#!/usr/bin/env node
// delegate-live-banner-ui.spec.mjs — #5165/#5167 验收：delegate 横幅流畅实时显示 +
// Delegate 会话 UI 调整（底栏去 token、顶部会话胶囊下实时统计小胶囊、顶部无截断、
// 主输入框模型名限宽不影响权限/思考胶囊）。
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
        send({
          type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId,
          messages: [
            { type: 'user', content: '开始任务', timestamp: Date.now() - 60000 },
            { type: 'ai', text: '收到，开始执行。', timestamp: Date.now() - 50000 },
          ],
          total: 2, offset: 0, hasMore: false,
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
      fontVariantNumeric: cs.fontVariantNumeric, hidden: el.hidden === true,
    };
  };
  const q = (sel) => overlay.querySelector(sel);
  const bar = q('#bgagent-bottom-bar');
  const chat = q('.flow-agent-chat');
  const head = q('.bgagent-mobile-heading') || q('.bgagent-floating-header');
  const title = q('.bgagent-title-capsule') || q('.bgagent-mobile-title');
  const pill = q('.bgagent-bottom-pill');
  const statusPill = q('.bgagent-status-pill');
  const heading = q('.bgagent-mobile-heading');
  const headCenter = q('.bgagent-head-center');
  const overlayTop = overlay.getBoundingClientRect().top;
  return {
    mobileLayer: document.body.classList.contains('mobile-layer'),
    docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    overlayTop,
    title: rect(title),
    stats: rect(q('#bgagent-stats')),
    statsHidden: document.querySelector('#bgagent-stats')?.hidden ?? null,
    statsInBottom: !!q('#bgagent-bottom-bar #bgagent-stats'),
    bottomText: (bar?.textContent || '').trim(),
    bottomBar: rect(bar),
    bottomPill: rect(pill),
    pillOverflow: pill ? getComputedStyle(pill).overflow : null,
    statusChip: rect(q('#bgagent-status-chip')),
    statusText: rect(q('#bgagent-status-text')),
    thinkChip: rect(q('#bgagent-think-chip')),
    modelChip: rect(q('#bgagent-model-chip')),
    modelChipText: rect(q('#bgagent-model-chip .bgagent-model-chip-text')),
    modelChipTitle: q('#bgagent-model-chip')?.title || '',
    turnActions: rect(q('#bgagent-turn-actions')),
    statusPill: statusPill ? (() => {
      const b = statusPill.getBoundingClientRect();
      return {
        x: +b.left.toFixed(2), y: +b.top.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2),
        bottom: +b.bottom.toFixed(2), text: (statusPill.textContent || '').trim(),
        parentClass: statusPill.parentElement?.className || '',
      };
    })() : null,
    headingChildren: heading ? [...heading.children].map((c) => c.id || c.className) : [],
    headCenterChildren: headCenter ? [...headCenter.children].map((c) => c.id || c.className) : [],
    chatPaddingTop: chat ? parseFloat(getComputedStyle(chat).paddingTop) : 0,
    headBottom: head ? head.getBoundingClientRect().bottom - overlayTop : null,
    flipChars: overlay.querySelectorAll('#bgagent-stats .nf-dc-flip-char').length,
    statDiffText: (q('#bgagent-stat-diff')?.textContent || '').trim(),
    statTokText: (q('#bgagent-stat-tokens')?.textContent || '').trim(),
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

  // ── B. Delegate 会话弹窗（底栏去 token + 顶部统计小胶囊 + 顶部无截断）──
  await page.evaluate(async ([longRef, sid]) => {
    const s = (await import('/js/state.js')).default;
    if (!s.sessionModelSelections) s.sessionModelSelections = {};
    s.sessionModelSelections[sid] = longRef;
  }, [LONG_MODEL, SID]);
  await openPopup(page);
  // 进入运行态（真实 agentStart 帧）：状态胶囊走表 + 终止钮在场（底部条最挤的形态）。
  await inject(page, { type: 'agentStart', sessionId: ROOT_SID, nodeSessionId: SID, name: AGENT, taskDescription: '验证 delegate 实时统计与顶部无截断' });
  await page.waitForFunction(() => {
    const s = document.querySelector('#bgagent-stats');
    return !!s && s.hidden === false;
  }, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(150);
  const pop = await page.evaluate(POPUP_READ);

  ok(`${cTag} 弹窗底栏移除 token 读数（#bgagent-stats 不在底栏）`,
    pop && pop.statsInBottom === false && !/tok/i.test(pop.bottomText),
    JSON.stringify({ inBottom: pop?.statsInBottom, bottomText: pop?.bottomText?.slice(0, 120) }));
  ok(`${cTag} 弹窗统计读数在顶部会话胶囊下方（diff + token）`,
    pop && pop.stats && pop.title
      && pop.stats.y >= pop.title.bottom - 0.5
      && Math.abs((pop.stats.x + pop.stats.w / 2) - (pop.title.x + pop.title.w / 2)) <= 2
      && /[+-]\d/.test(pop.statTokText + pop.statDiffText) === false
      && /tok/.test(pop.statTokText),
    JSON.stringify({ title: pop?.title && { y: pop.title.y, bottom: pop.title.bottom, cx: +((pop.title.x + pop.title.w / 2).toFixed(1)) }, stats: pop?.stats && { y: pop.stats.y, bottom: pop.stats.bottom, cx: +((pop.stats.x + pop.stats.w / 2).toFixed(1)) }, tok: pop?.statTokText, diff: pop?.statDiffText }));
  ok(`${cTag} 弹窗顶部会话胶囊无截断（折行/不裁切/全文可见）`,
    pop && pop.title
      && pop.title.whiteSpace === 'normal'
      && pop.title.overflow === 'visible'
      && pop.title.textOverflow !== 'ellipsis'
      && pop.title.scrollW <= pop.title.clientW + 1
      && pop.title.text.includes('0123456789')
      && pop.title.h >= 34,
    JSON.stringify({ ws: pop?.title?.whiteSpace, ov: pop?.title?.overflow, to: pop?.title?.textOverflow, sw: pop?.title?.scrollW, cw: pop?.title?.clientW, h: pop?.title?.h, okLen: pop?.title?.text?.includes('0123456789') }));
  ok(`${cTag} 弹窗顶部让位覆盖折行标题（首条消息不被压）`,
    pop && pop.chatPaddingTop >= pop.headBottom + 4,
    JSON.stringify({ paddingTop: pop?.chatPaddingTop, headBottom: pop?.headBottom }));
  ok(`${cTag} 弹窗统计胶囊 tabular-nums 且未溢出`,
    pop && pop.stats && /tabular-nums/.test(pop.stats.fontVariantNumeric || '')
      && pop.stats.scrollW <= pop.stats.clientW + 1,
    JSON.stringify({ fvn: pop?.stats?.fontVariantNumeric, sw: pop?.stats?.scrollW, cw: pop?.stats?.clientW }));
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
    ok(`${cTag} 手机弹窗：标题→状态→统计小胶囊同列（状态胶囊在 heading 内）`,
      pop.headingChildren.some((c) => c.includes('bgagent-mobile-title'))
        && pop.headingChildren.some((c) => c === 'bgagent-status-pill')
        && pop.headingChildren.includes('bgagent-stats')
        && pop.statusPill && pop.statusPill.parentClass.includes('bgagent-mobile-heading')
        && pop.statusPill.bottom <= pop.stats.y + 0.5,
      JSON.stringify({ children: pop.headingChildren, pill: pop.statusPill && { bottom: pop.statusPill.bottom, parent: pop.statusPill.parentClass }, statsY: pop.stats?.y }));
  } else {
    ok(`${cTag} 桌面弹窗：顶部居中栈 = 标题胶囊 + 统计小胶囊`,
      pop.headCenterChildren.some((c) => c.includes('bgagent-title-capsule')) && pop.headCenterChildren.includes('bgagent-stats')
        && pop.headCenterChildren[0].includes('bgagent-title-capsule'),
      JSON.stringify({ children: pop.headCenterChildren }));
  }
  ok(`${cTag} 弹窗无横向溢出`, pop && pop.docOverflow === false);

  // 实时统计：初始值来自卡片（7500 tok），usageUpdate 逐轮累计、toolEnd 本地 diff、
  // server diff 优先、帧合并（60 连发只落少量 DOM 变更）。
  const initial = await page.evaluate(() => ({
    tok: (document.querySelector('#bgagent-stat-tokens')?.textContent || '').trim(),
    diff: (document.querySelector('#bgagent-stat-diff')?.textContent || '').trim(),
    hidden: document.querySelector('#bgagent-stats')?.hidden ?? null,
  }));
  ok(`${cTag} 实时统计初值来自卡片（7500 -> 7.5k tok，diff 缺失时占位稳定）`,
    initial.tok === '7.5k tok' && initial.diff === '' && initial.hidden === false,
    JSON.stringify(initial));

  await inject(page, { type: 'usageUpdate', sessionId: ROOT_SID, nodeSessionId: SID, inputTokens: 1200, outputTokens: 300, model: LONG_MODEL });
  await page.waitForFunction(() => (document.querySelector('#bgagent-stat-tokens')?.textContent || '').trim() === '9k tok', null, { timeout: 3000 }).catch(() => {});
  await inject(page, { type: 'agentToolEnd', sessionId: ROOT_SID, nodeSessionId: SID, label: 'Edit', summary: 'Updated foo.js', content: 'OK:UPDATED foo.js, 12 added, 3 removed\n@@ -1,3 +1,12 @@\n+line', isError: false, input: { file_path: 'src/foo.js' } });
  await inject(page, { type: 'agentToolEnd', sessionId: ROOT_SID, nodeSessionId: SID, label: 'Write', summary: 'Created bar.js', content: 'OK:CREATED bar.js, 5 lines\n@@ -0,0 +1,5 @@\n+a', isError: false, input: { file_path: 'src/bar.js' } });
  await page.waitForFunction(() => (document.querySelector('#bgagent-stat-diff')?.textContent || '').trim().includes('+17'), null, { timeout: 3000 }).catch(() => {});
  const afterLive = await page.evaluate(() => ({
    tok: (document.querySelector('#bgagent-stat-tokens')?.textContent || '').trim(),
    diff: (document.querySelector('#bgagent-stat-diff')?.textContent || '').trim(),
    flip: document.querySelectorAll('#bgagent-stats .nf-dc-flip-char').length,
  }));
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
    const wrap = document.querySelector('#bgagent-stats');
    const tokEl = document.querySelector('#bgagent-stat-tokens');
    let records = 0;
    const obs = new MutationObserver((rs) => { records += rs.length; });
    obs.observe(wrap, { childList: true, characterData: true, subtree: true, attributes: true });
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
    return { records, tok: (tokEl.textContent || '').trim(), diff: (document.querySelector('#bgagent-stat-diff')?.textContent || '').trim() };
  }, SID);
  ok(`${cTag} 帧合并：60 连发事件只落少量 DOM 变更且最终值正确`,
    burst.records > 0 && burst.records <= 45 && burst.tok === '80.8k tok' && /\+159/.test(burst.diff) && /-69/.test(burst.diff),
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
      && chipStable(rectBefore.stats, rectAfter.stats),
    JSON.stringify({ status: [rectBefore.statusChip?.w, rectAfter.statusChip?.w], think: [rectBefore.thinkChip?.x, rectAfter.thinkChip?.x], model: [rectBefore.modelChip?.x, rectAfter.modelChip?.x], stats: [rectBefore.stats?.y, rectAfter.stats?.y] }));

  // 明暗前后截图（整页）
  for (const theme of ['light', 'dark']) {
    await page.evaluate((th) => document.documentElement.setAttribute('data-theme', th), theme);
    await page.waitForTimeout(180);
    const shot = join(SHOTS, `${TAG}-${tag}-${theme}-popup.png`);
    await page.screenshot({ path: shot });
    if (theme === colorScheme) {
      const shotC = join(SHOTS, `${TAG}-${tag}-${theme}-composer.png`);
      await page.screenshot({ path: shotC });
    }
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

writeFileSync(join(OUT, `${TAG}-readings.json`), JSON.stringify({ tag: TAG, webRoot: WEB_ROOT, failures, checks }, null, 2));
console.log(`\n[${TAG}] ${failures === 0 ? 'ALL GREEN' : `${failures} FAIL`} — checks ${checks.length} → ${join(OUT, `${TAG}-readings.json`)}`);
process.exit(failures === 0 ? 0 : 1);
