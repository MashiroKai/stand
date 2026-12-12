#!/usr/bin/env node
// bgagent-popup-capsule-menus.spec.mjs — 后台智能体/Delegate 详情弹窗（bgAgentPopup）
// 四个按钮的点击回归闸（#4703 正式修复批 · 2026-12-12）。
//
// 被验对象（作者报障面，逐条对应本批修法）：
//   R1 底栏「思考 · X」胶囊 → #bgagent-think-menu：菜单必须真的能看见、能点。
//      判据不是「菜单是否渲染」（改前它一直渲染着），而是**命中是谁**：
//      document.elementFromPoint(菜单中心) 必须落在菜单自身/其子元素上；同时
//      菜单 computed z-index 必须高于弹窗浮层。改前 = 262 vs 1000 ⇒ 命中
//      .flow-agent-modal（实底不透明弹窗整块压住）——用户看到的就是「点了没反应」。
//   R2 底栏「模型」胶囊 → #bgagent-model-menu：同上命中判据 + 两级选择（服务商 →
//      模型）确实发出 setSessionModel 且胶囊字面跟着变。
//   R3 菜单交互完整性：点选项即关闭并生效、外部点击关闭、Escape 关闭。
//   R4 右上角 ⤢ 展开钮：elementFromPoint 命中按钮本身，点击后弹窗几何**真实放大**
//      到 calc(100vw-32px)×calc(100vh-32px)，再点还原；并在**尾部再插一条同权重
//      竞争规则**（.flow-agent-overlay.fullscreen .flow-agent-modal，flowAgentPopup
//      的单源规则）之后仍然放大 —— 这是本批把选择器抬到 `html …` 权重的目的：
//      展开成功不再取决于两个模块的样式注入顺序。
//   R5 「继续展开（剩余 N 字）」：点击按步进展开到全文并移除按钮（截断原文完整
//      可见 = 尾标记出现）。
//   R6 跨次挂接索引：同一 stage 二次挂接时，已带按钮的气泡不得吞掉后续气泡的
//      原文位次（改前 continue 分支漏 matchIdx++ ⇒ 后面那颗按钮点出来是**别人**
//      的全文）。
//   R7 运行中口径（作者裁定 2026-12-12 23:53「运行中也允许改，下一轮生效」）：
//      运行中两个菜单顶部都必须有「下一轮生效」副注且可见、可点选；终态会话不挂
//      这条承诺。
// 负对照（闸不自证空转）：
//   N1 把两个菜单强行钉回改前的 z-index: 262 ⇒ R1 命中判据必须变红（红不出
//      改前缺陷，闸就是空转）。
//
// 用法：node tests/bgagent-popup-capsule-menus.spec.mjs [--shots-dir <dir>]
// Exit：0 = 全绿且负对照红；1 = 有违例；2 = 环境缺失（无浏览器）。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const shotsIdx = argv.indexOf('--shots-dir');
const SHOTS = shotsIdx >= 0 ? argv[shotsIdx + 1] : join(HERE, '..', 'tmp', 'bgagent-popup-capsule-menus');
mkdirSync(SHOTS, { recursive: true });

const CLOCK = 1797090000000;
const SID = 'delegate-CapsuleMenus-1';
const ROOT_SID = 'capsule-menus-root';
// 尾标记刻意用 markdown 不会改写的 ASCII 串：它出现/缺席就是「原文是否展开到底」。
const TAIL = 'TAILTOKEN9F3';
const LONG_TEXT = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the long assistant answer`).join('\n') + `\n${TAIL}`;

const historyRows = () => [
  { type: 'ai', text: 'Two refinements: make the role cells legible.', timestamp: CLOCK - 30e3 },
  { type: 'ai', text: LONG_TEXT, timestamp: CLOCK - 20e3 },
];

// ── 页面内测量（读数即交付物）────────────────────────────────────────────
const MEASURE_MENU = (args) => {
  const { menuId, chipId } = args;
  const f = (n) => +Number(n).toFixed(1);
  const q = (s) => document.querySelector(s);
  const menu = q('#' + menuId);
  const chip = q('#' + chipId);
  const overlay = q('.bgagent-overlay');
  const out = { menuId, chipId };
  if (!menu || !chip) return { ...out, violations: [{ rule: 'R0', what: 'menu/chip missing', menu: !!menu, chip: !!chip }] };
  out.hidden = menu.hidden;
  out.rect = (() => { const r = menu.getBoundingClientRect(); return { l: f(r.left), t: f(r.top), w: f(r.width), h: f(r.height) }; })();
  out.zIndex = getComputedStyle(menu).zIndex;
  out.overlayZ = overlay ? getComputedStyle(overlay).zIndex : null;
  out.rows = menu.querySelectorAll('button[role="option"], button[data-action]').length;
  const note = menu.querySelector('.bgagent-menu-note');
  out.note = note ? {
    text: note.textContent,
    first: menu.firstElementChild === note,
    h: f(note.getBoundingClientRect().height),
    inside: (() => {
      const nr = note.getBoundingClientRect(); const mr = menu.getBoundingClientRect();
      return nr.top >= mr.top - 0.5 && nr.bottom <= mr.bottom + 0.5 && nr.height > 8;
    })(),
  } : null;
  const r = menu.getBoundingClientRect();
  out.center = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  const hit = document.elementFromPoint(out.center.x, out.center.y);
  out.hit = hit ? { tag: hit.tagName, cls: String(hit.className || '').slice(0, 48), id: hit.id || '' } : null;
  out.violations = [];
  if (menu.hidden) out.violations.push({ rule: 'R1a', what: 'menu still hidden after chip click' });
  if (!(Number(out.zIndex) > Number(out.overlayZ))) {
    out.violations.push({ rule: 'R1b', what: 'menu z-index not above the overlay', z: out.zIndex, overlayZ: out.overlayZ });
  }
  if (!hit || !menu.contains(hit)) {
    out.violations.push({ rule: 'R1c', what: 'elementFromPoint at menu center is NOT the menu', hit: out.hit });
  }
  if (!(r.height > 8 && r.width > 8)) out.violations.push({ rule: 'R1d', what: 'menu has no usable box', rect: out.rect });
  return out;
};

const MEASURE_EXPAND = () => {
  const f = (n) => +Number(n).toFixed(1);
  const q = (s) => document.querySelector(s);
  const modal = q('.bgagent-overlay .flow-agent-modal');
  const btn = q('#bgagent-expand-fab');
  if (!modal || !btn) return { violations: [{ rule: 'R4-0', what: 'modal/expand button missing', modal: !!modal, btn: !!btn }] };
  const mr = modal.getBoundingClientRect();
  const br = btn.getBoundingClientRect();
  const cx = Math.round(br.left + br.width / 2);
  const cy = Math.round(br.top + br.height / 2);
  const hit = document.elementFromPoint(cx, cy);
  return {
    vw: innerWidth, vh: innerHeight,
    modal: { w: f(mr.width), h: f(mr.height) },
    btn: { x: cx, y: cy, w: f(br.width), h: f(br.height) },
    expanded: modal.classList.contains('is-expanded'),
    ariaPressed: btn.getAttribute('aria-pressed'),
    hitIsButton: !!hit && (hit === btn || btn.contains(hit)),
    hit: hit ? { tag: hit.tagName, cls: String(hit.className || '').slice(0, 48), id: hit.id || '' } : null,
    violations: [],
  };
};

const CROSS_ATTACH = async () => {
  // R6：同一 stage 的二次挂接。手工搭 stage（不依赖历史渲染顺序），把第一颗
  // 气泡的按钮**留下**、删掉第二颗的按钮，再挂接一次 ⇒ 得到「已带按钮的气泡在
  // 前面、缺按钮的气泡在后面」这一 continue 分支的真实前置状态。
  const mod = await import('/js/bgAgentVirtualList.js');
  const stage = document.createElement('div');
  stage.style.cssText = 'position:absolute;left:-9999px;top:0;width:600px';
  const mk = (txt) => {
    const row = document.createElement('div'); row.className = 'row ai';
    const bubble = document.createElement('div'); bubble.className = 'bubble ai';
    const body = document.createElement('div'); body.className = 'markdown-body'; body.textContent = txt;
    bubble.appendChild(body); row.appendChild(bubble); stage.appendChild(row);
    return { row, bubble };
  };
  const A = 'A'.repeat(260) + '-AAA-END';
  const B = 'B'.repeat(260) + '-BBB-END';
  mk(A.slice(0, 120)); mk(B.slice(0, 120));
  document.body.appendChild(stage);
  const msgs = [{ type: 'ai', text: A }, { type: 'ai', text: B }];
  const { truncatedMap } = mod.prepareMessagesForPopup(msgs);
  mod.attachMarkdownExpandButtons(stage, msgs, truncatedMap);
  const first = Array.from(stage.querySelectorAll('.bgagent-md-expand-btn'));
  // 只留第一颗按钮，删掉第二颗 ⇒ 下一次挂接命中 continue 分支。
  if (first[1]) first[1].remove();
  mod.attachMarkdownExpandButtons(stage, msgs, truncatedMap);
  const bubbles = Array.from(stage.querySelectorAll('.bubble.ai'));
  const secondBtn = bubbles[1].parentElement.querySelector('.bgagent-md-expand-btn');
  const before = bubbles[1].textContent;
  if (secondBtn) secondBtn.click();
  const after = bubbles[1].textContent;
  const out = {
    keptFirstBtn: !!bubbles[0].parentElement.querySelector('.bgagent-md-expand-btn'),
    secondBtnPresent: !!secondBtn,
    secondBtnLabel: secondBtn ? secondBtn.textContent : null,
    secondShowsOwnTail: after.includes('-BBB-END'),
    secondLeakedFirstText: after.includes('-AAA-END'),
    beforeChars: before.length,
    afterChars: after.length,
    violations: [],
  };
  if (!secondBtn) out.violations.push({ rule: 'R6a', what: 'second bubble got no expand button after re-attach' });
  if (!out.secondShowsOwnTail) out.violations.push({ rule: 'R6b', what: 'second bubble did not expand to ITS OWN full text (index mismatch)' });
  if (out.secondLeakedFirstText) out.violations.push({ rule: 'R6c', what: 'second bubble expanded the FIRST message text' });
  stage.remove();
  return out;
};

const CLICK_THINK_OPTION = (effort) => {
  const row = document.querySelector(`#bgagent-think-menu button[data-effort="${effort}"]`);
  if (!row) return { clicked: false };
  const r = row.getBoundingClientRect();
  const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
  row.click();
  const chip = document.querySelector('#bgagent-think-chip');
  const menu = document.querySelector('#bgagent-think-menu');
  const sent = (window.__wsSent || []).filter((f) => f.type === 'setSessionThinking');
  return {
    clicked: true,
    optionHitSelf: !!hit && (hit === row || row.contains(hit)),
    chip: chip ? chip.textContent : null,
    menuHidden: !!menu && menu.hidden,
    frame: sent.length ? sent[sent.length - 1] : null,
  };
};

const CLICK_MODEL_PROVIDER = (provider) => {
  const row = Array.from(document.querySelectorAll('#bgagent-model-menu button[role="option"]'))
    .find((b) => b.dataset.ref === provider);
  if (!row) return { clicked: false };
  const r = row.getBoundingClientRect();
  const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
  row.click();
  const menu = document.querySelector('#bgagent-model-menu');
  return {
    clicked: true,
    optionHitSelf: !!hit && (hit === row || row.contains(hit)),
    menuHidden: !!menu && menu.hidden,
    rowCount: menu ? menu.querySelectorAll('button[role="option"]').length : 0,
    hasBack: !!document.querySelector('#bgagent-model-menu button[data-action="back"]'),
  };
};

const CLICK_MODEL_REF = (ref) => {
  const row = Array.from(document.querySelectorAll('#bgagent-model-menu button[role="option"]'))
    .find((b) => b.dataset.ref === ref);
  if (!row) return { clicked: false };
  const r = row.getBoundingClientRect();
  const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
  row.click();
  const chip = document.querySelector('#bgagent-model-chip');
  const menu = document.querySelector('#bgagent-model-menu');
  const sent = (window.__wsSent || []).filter((f) => f.type === 'setSessionModel');
  return {
    clicked: true,
    optionHitSelf: !!hit && (hit === row || row.contains(hit)),
    chip: chip ? chip.textContent : null,
    menuHidden: !!menu && menu.hidden,
    frame: sent.length ? sent[sent.length - 1] : null,
  };
};

const CLICK_EXPAND = () => {
  const btn = document.querySelector('#bgagent-expand-fab');
  if (!btn) return { clicked: false };
  const r = btn.getBoundingClientRect();
  const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
  btn.click();
  return { clicked: true, hitIsButton: !!hit && (hit === btn || btn.contains(hit)) };
};

// ── 单格用例 ─────────────────────────────────────────────────────────────
async function popupCase(browser, { tag, dark, status = 'Processing', terminal = false, forceMenuZ, extraCompetitor = false, doExpand = false, doLongText = false }) {
  const s = await createSession(browser, {
    width: 1440, height: 900, colorScheme: dark ? 'dark' : 'light', clock: CLOCK,
    apiStubs: {
      '/api/agents': { body: { current: 'Irical/deepseek-flash', preferred: 'Irical/deepseek-flash' } },
      '/api/delegates': {
        body: {
          record: {
            id: SID, title: 'Capsule菜单回归', name: 'D15', createdAt: CLOCK - 3.1 * 3600e3,
            executor: 'claude', project: 'stand', taskId: '1', parentSessionId: ROOT_SID, reportDetail: '',
          },
          live: { status }, verdict: null, task: null, childrenCount: 0,
        },
      },
    },
  });
  await s.boot({ sessionId: ROOT_SID, messages: [] });
  await s.frame({ type: 'modelOptions', models: [{ ref: 'Irical/deepseek-flash' }, { ref: 'OpenAI/gpt-5' }] });
  // 弹窗历史走产品自己的 getHistory 帧：应答必须回带同一条 requestId
  // （matchHistoryResponse 的迟到帧闸），否则整帧被丢弃、弹窗体是空的。
  await s.page.evaluate(([sid, msgs]) => {
    window.__n = 0;
    setInterval(() => {
      const sent = window.__wsSent || [];
      const pend = sent.filter((fr) => fr.type === 'getHistory' && fr.sessionId === sid);
      if (pend.length > window.__n) {
        window.__n = pend.length;
        const req = pend[pend.length - 1];
        window.__wsMock.onmessage({ data: JSON.stringify({ type: 'historyPage', sessionId: sid, requestId: req.requestId, messages: msgs, total: msgs.length, offset: 0, hasMore: false }) });
      }
    }, 40);
  }, [SID, historyRows()]);
  await settle(s.page, 150);
  await s.frame({
    type: 'activeAgents',
    agents: [{
      rootSessionId: ROOT_SID, sessionId: SID, agentId: SID, name: 'D15', task: 'Capsule菜单回归',
      kind: 'Delegate', status, startedAt: CLOCK - 3.1 * 3600e3, retryCount: 0,
    }],
  });
  await settle(s.page, 150);
  await s.page.evaluate(async (sid) => {
    const m = await import('/js/bgAgentPopup.js');
    m.openStepPopup(sid, 'D15', 'Capsule菜单回归');
  }, SID);
  await s.page.waitForTimeout(1500);
  await settle(s.page, 300);

  if (forceMenuZ) {
    // N1 负对照：钉回改前层带（262 < 浮层 1000）。
    await s.page.evaluate(() => {
      document.head.insertAdjacentHTML('beforeend',
        `<style id="nf-prefix-z">#bgagent-think-menu,#bgagent-model-menu{z-index:262 !important}</style>`);
    });
    await settle(s.page, 120);
  }
  if (terminal) {
    // 终态腿：走产品自己的 lifecycle 帧（interceptBgAgentStep），不用快照猜。
    await s.frame({ type: 'agentDone', nodeSessionId: SID, sessionId: SID });
    await settle(s.page, 200);
  }

  const res = { tag, status, terminal };

  // ── R1/R7 思考菜单 ──
  await s.page.click('#bgagent-think-chip');
  await settle(s.page, 200);
  res.think = await s.page.evaluate(MEASURE_MENU, { menuId: 'bgagent-think-menu', chipId: 'bgagent-think-chip' });
  await s.page.screenshot({ path: join(SHOTS, `${tag}-think-menu.png`), animations: 'disabled', scale: 'css' });
  if (!forceMenuZ) {
    res.thinkOption = await s.page.evaluate(CLICK_THINK_OPTION, 'high');
    await settle(s.page, 120);
    // 再开一次验 Escape / 外部点击（选完已关闭，重开）
    await s.page.click('#bgagent-think-chip');
    await settle(s.page, 150);
    await s.page.keyboard.press('Escape');
    await settle(s.page, 120);
    res.escapeCloses = await s.page.evaluate(() => !!document.querySelector('#bgagent-think-menu')?.hidden);
    await s.page.click('#bgagent-think-chip');
    await settle(s.page, 150);
    // 外部点击 = 点弹窗标题胶囊（弹窗内的非菜单面）
    const capsule = await s.page.$('.bgagent-title-capsule');
    if (capsule) await capsule.click();
    await settle(s.page, 150);
    res.outsideClickCloses = await s.page.evaluate(() => !!document.querySelector('#bgagent-think-menu')?.hidden);
  } else {
    res.thinkOption = null;
  }

  // ── R2 模型菜单 ──
  await s.page.click('#bgagent-model-chip');
  await settle(s.page, 200);
  res.model = await s.page.evaluate(MEASURE_MENU, { menuId: 'bgagent-model-menu', chipId: 'bgagent-model-chip' });
  await s.page.screenshot({ path: join(SHOTS, `${tag}-model-menu.png`), animations: 'disabled', scale: 'css' });
  // 负对照格用程序化 click：被压住时用户点不到菜单，但其余判据仍要可读。
  res.modelProvider = await s.page.evaluate(CLICK_MODEL_PROVIDER, 'Irical');
  await settle(s.page, 150);
  res.modelPick = await s.page.evaluate(CLICK_MODEL_REF, 'Irical/deepseek-flash');
  await settle(s.page, 150);

  // ── R4 展开钮 ──
  if (doExpand) {
    res.expandBefore = await s.page.evaluate(MEASURE_EXPAND);
    res.expandClick1 = await s.page.evaluate(CLICK_EXPAND);
    await s.page.waitForTimeout(420);
    await settle(s.page, 200);
    if (extraCompetitor) {
      // ⤢ 同权重竞争的反向证明：在 HEAD 尾部再插一条 flowAgentPopup 的单源规则
      // （权重 0,3,0，比旧选择器「同权重 + 靠后」），真修法必须仍然放大。
      await s.page.evaluate(() => {
        document.head.insertAdjacentHTML('beforeend',
          '<style id="nf-order-competitor">.flow-agent-overlay.fullscreen .flow-agent-modal{width:90%;max-width:720px;height:80vh;max-height:85vh}</style>');
      });
      await settle(s.page, 150);
    }
    res.expandAfter = await s.page.evaluate(MEASURE_EXPAND);
    await s.page.screenshot({ path: join(SHOTS, `${tag}-expanded.png`), animations: 'disabled', scale: 'css' });
    res.expandClick2 = await s.page.evaluate(CLICK_EXPAND);
    await s.page.waitForTimeout(420);
    await settle(s.page, 200);
    res.expandRestored = await s.page.evaluate(MEASURE_EXPAND);
    if (extraCompetitor) {
      await s.page.evaluate(() => document.getElementById('nf-order-competitor')?.remove());
    }
  }

  // ── R5 继续展开 ──
  if (doLongText) {
    res.longText = await s.page.evaluate(async () => {
      const f = (n) => +Number(n).toFixed(1);
      const out = { clicks: 0, violations: [] };
      const btn = () => document.querySelector('.bgagent-md-expand-btn');
      const bubble = () => {
        const bs = Array.from(document.querySelectorAll('.bgagent-overlay .row.ai .bubble.ai'));
        return bs[bs.length - 1] || null;
      };
      const b0 = bubble();
      if (!btn() || !b0) { out.violations.push({ rule: 'R5-0', what: 'no expand button / bubble', btn: !!btn(), bubble: !!b0 }); return out; }
      out.btnLabel = btn().textContent;
      out.beforeChars = b0.textContent.length;
      out.tailBefore = b0.textContent.includes('TAILTOKEN9F3');
      out.btnHitSelf = (() => {
        const r = btn().getBoundingClientRect();
        const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
        return !!hit && (hit === btn() || btn().contains(hit));
      })();
      out.btnRect = (() => { const r = btn().getBoundingClientRect(); return { w: f(r.width), h: f(r.height) }; })();
      for (let i = 0; i < 8 && btn(); i++) {
        btn().click();
        out.clicks++;
        await new Promise((r) => setTimeout(r, 60));
      }
      const b1 = bubble();
      out.afterChars = b1 ? b1.textContent.length : 0;
      out.tailAfter = b1 ? b1.textContent.includes('TAILTOKEN9F3') : false;
      out.btnGone = !btn();
      if (!out.btnGone) out.violations.push({ rule: 'R5a', what: 'expand button survived full expansion' });
      if (!out.tailAfter) out.violations.push({ rule: 'R5b', what: 'full text tail token never appeared' });
      if (!(out.afterChars > out.beforeChars)) out.violations.push({ rule: 'R5c', what: 'bubble text did not grow' });
      if (out.tailBefore) out.violations.push({ rule: 'R5d', what: 'bubble was not truncated to begin with' });
      return out;
    });
    await s.page.screenshot({ path: join(SHOTS, `${tag}-longtext.png`), animations: 'disabled', scale: 'css' });
    res.crossAttach = await s.page.evaluate(CROSS_ATTACH);
  }

  // ── 违例汇总（本格）──
  res.violations = [];
  const collect = (name, obj, rules) => {
    if (!obj) return;
    for (const v of obj.violations || []) res.violations.push({ case: name, ...v });
  };
  collect('think', res.think);
  collect('model', res.model);
  collect('longText', res.longText);
  collect('crossAttach', res.crossAttach);
  collect('expandBefore', res.expandBefore);
  collect('expandAfter', res.expandAfter);
  // R3 交互完整性
  if (!forceMenuZ) {
    if (!res.thinkOption?.clicked) res.violations.push({ case: 'R3', rule: 'R3a', what: 'think option not clickable' });
    if (res.thinkOption && !res.thinkOption.optionHitSelf) res.violations.push({ case: 'R3', rule: 'R3b', what: 'think option was not the top hit' });
    if (res.thinkOption && !res.thinkOption.menuHidden) res.violations.push({ case: 'R3', rule: 'R3c', what: 'think menu stayed open after pick' });
    if (res.thinkOption && !(res.thinkOption.frame && res.thinkOption.frame.thinking?.effort === 'high')) {
      res.violations.push({ case: 'R3', rule: 'R3d', what: 'no setSessionThinking frame for the picked effort', frame: res.thinkOption?.frame });
    }
    if (res.escapeCloses !== true) res.violations.push({ case: 'R3', rule: 'R3e', what: 'Escape did not close the menu' });
    if (res.outsideClickCloses !== true) res.violations.push({ case: 'R3', rule: 'R3f', what: 'outside click did not close the menu' });
    if (!res.modelProvider?.clicked) res.violations.push({ case: 'R3', rule: 'R3g', what: 'model provider row not clickable' });
    if (res.modelProvider && !res.modelProvider.hasBack) res.violations.push({ case: 'R3', rule: 'R3h', what: 'models level has no back row' });
    if (!res.modelPick?.clicked) res.violations.push({ case: 'R3', rule: 'R3i', what: 'model row not clickable' });
    if (res.modelPick && !(res.modelPick.frame && String(res.modelPick.frame.modelRef || '').includes('deepseek-flash'))) {
      res.violations.push({ case: 'R3', rule: 'R3j', what: 'no setSessionModel frame for the picked model', frame: res.modelPick?.frame });
    }
    if (res.modelPick && !String(res.modelPick.chip || '').includes('deepseek-flash')) {
      res.violations.push({ case: 'R3', rule: 'R3k', what: 'model chip label did not follow the pick', chip: res.modelPick?.chip });
    }
  }
  // R7 运行中副注（作者裁定 2026-12-12 23:53）
  if (!forceMenuZ) {
    const running = !terminal;
    for (const [name, m] of [['think', res.think], ['model', res.model]]) {
      if (!m) continue;
      if (running && !m.note) res.violations.push({ case: 'R7', rule: 'R7a', what: `no next-turn note in ${name} menu` });
      if (running && m.note && !m.note.inside) res.violations.push({ case: 'R7', rule: 'R7b', what: `next-turn note not visible in ${name} menu`, note: m.note });
      if (running && m.note && !m.note.first) res.violations.push({ case: 'R7', rule: 'R7c', what: `next-turn note is not the first item in ${name} menu` });
      if (!running && m.note) res.violations.push({ case: 'R7', rule: 'R7d', what: `terminal session still advertises next-turn in ${name} menu` });
    }
  }
  // R4 展开几何
  if (doExpand) {
    const before = res.expandBefore;
    const after = res.expandAfter;
    const restored = res.expandRestored;
    if (!before?.hitIsButton) res.violations.push({ case: 'R4', rule: 'R4a', what: 'expand button is not the top hit (occluded)', hit: before?.hit });
    if (!after?.expanded) res.violations.push({ case: 'R4', rule: 'R4b', what: 'modal did not take .is-expanded' });
    if (after && before) {
      const wantW = after.vw - 32; const wantH = after.vh - 32;
      if (!(after.modal.w > before.modal.w + 40)) res.violations.push({ case: 'R4', rule: 'R4c', what: 'modal width did not grow', before: before.modal, after: after.modal });
      if (!(after.modal.h > before.modal.h + 40)) res.violations.push({ case: 'R4', rule: 'R4d', what: 'modal height did not grow', before: before.modal, after: after.modal });
      if (!(Math.abs(after.modal.w - wantW) <= 2)) res.violations.push({ case: 'R4', rule: 'R4e', what: 'expanded width != calc(100vw-32px)', got: after.modal.w, want: wantW });
      if (!(Math.abs(after.modal.h - wantH) <= 2)) res.violations.push({ case: 'R4', rule: 'R4f', what: 'expanded height != calc(100vh-32px)', got: after.modal.h, want: wantH });
    }
    if (after && after.ariaPressed !== 'true') res.violations.push({ case: 'R4', rule: 'R4g', what: 'aria-pressed not true while expanded', got: after.ariaPressed });
    if (restored) {
      if (restored.expanded) res.violations.push({ case: 'R4', rule: 'R4h', what: 'second click did not restore' });
      if (before && Math.abs(restored.modal.w - before.modal.w) > 2) res.violations.push({ case: 'R4', rule: 'R4i', what: 'restored width differs from the original', before: before.modal, restored: restored.modal });
      if (before && Math.abs(restored.modal.h - before.modal.h) > 2) res.violations.push({ case: 'R4', rule: 'R4j', what: 'restored height differs from the original', before: before.modal, restored: restored.modal });
      if (restored.ariaPressed !== 'false') res.violations.push({ case: 'R4', rule: 'R4k', what: 'aria-pressed not false after restore', got: restored.ariaPressed });
    }
  }
  res.pageErrors = s.errors.slice(0, 5);
  await s.close();
  return res;
}

// ── 报告 ────────────────────────────────────────────────────────────────
const report = [];
let failed = 0;
const line = (tag, res, expectRed = false) => {
  const red = (res.violations || []).length > 0;
  const ok = expectRed ? red : !red;
  if (!ok) failed++;
  report.push({ ok, tag, expectRed, res });
  console.log(`${ok ? (expectRed ? 'PASS(red as designed)' : 'PASS') : 'FAIL'} ${tag} ` + JSON.stringify(res));
};

const main = async () => {
  const pwRes = loadPlaywright();
  const pw = pwRes.mod.playwright || pwRes.mod;
  const { browser, label } = await launchBrowser(pw);
  console.log(`[bgagent-popup-capsule-menus] browser=${label}`);

  // P1 桌面深色运行中：菜单命中 + 选择生效 + 运行中副注 + ⤢ + 继续展开 + 跨次挂接
  line('P1-desktop-running-dark', await popupCase(browser, {
    tag: 'P1-desktop-running-dark', dark: true, status: 'Processing',
    doExpand: true, extraCompetitor: true, doLongText: true,
  }));
  // P2 桌面浅色运行中：同判据另一档色（作者两档都在用）
  line('P2-desktop-running-light', await popupCase(browser, {
    tag: 'P2-desktop-running-light', dark: false, status: 'Processing', doExpand: true,
  }));
  // P3 终态会话（agentDone 真帧）：仍可改，但不再印「下一轮生效」
  line('P3-desktop-terminal', await popupCase(browser, {
    tag: 'P3-desktop-terminal', dark: true, status: 'Processing', terminal: true,
  }));
  // N1 负对照：钉回改前 z-index ⇒ 命中判据必红
  line('N1-prefix-zindex-red', await popupCase(browser, {
    tag: 'N1-prefix-zindex-red', dark: true, status: 'Processing', forceMenuZ: true,
  }), true);

  await browser.close();
  const summary = join(SHOTS, 'readings.json');
  writeFileSync(summary, JSON.stringify(report, null, 1));
  console.log(`readings: ${summary}`);
  if (failed) { console.error(`bgagent-popup-capsule-menus: ${failed} failure(s)`); process.exit(1); }
  console.log('bgagent-popup-capsule-menus: green');
};

main().catch((e) => {
  console.error(`bgagent-popup-capsule-menus: ${e && e.message ? e.message.split('\n')[0] : e}`);
  process.exit(e && /playwright|browser|Executable/i.test(String(e.message)) ? 2 : 1);
});
