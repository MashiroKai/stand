// panel-horizontal-bound.spec.mjs — 面板横向空间边界 · 渲染腿
// （panel-horizontal-bound 批 2026-12-21；作者令逐字：「我们面板都必须要有横向的
//   空间限制 作为面板的设计约束 要避免出现目前插件面板出现的情况。另外群聊设计
//   对话 也要让消息铺满」）
//
// 单源规范 = design-language/references/frontend/panel-spec.md §5.2「面板横向空间
// 边界」；静态腿 = scripts/check-panel-unify.mjs P5（规范在位 + 截断纪律登记表）。
// 本文件 = 真渲染读数（真实浏览器 + 真实 CSS + getBoundingClientRect）：
//   · 插件面板（作者截图报障面）：手机 375×812 与桌面 1440×900 两档，展开卡片后
//     面板子树零横向出界、页面级零横向滚动（scrollWidth ≤ 视口）；
//   · 群聊会话窗：消息行横向铺满会话窗内容宽（长消息泡宽 ≈ 流内容宽），桌面 +
//     手机两档；好友/设备窗不受影响（80% 上限照旧）——群聊作用域单独处理。
//
// Run: node <stand>/node_modules/@playwright/test/cli.js test tests/panel-horizontal-bound.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openHubPage } from './_mobile-dock-nav.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
// 证据目录：仓规 = 检出外的 .stand/tmp/<批次>/evidence（主检出跑时落 <repo>/.stand/tmp 同名批）。
const EVIDENCE_DIR = process.env.PANEL_BOUND_EVIDENCE_DIR
  || resolve(HERE, '..', '..', '..', 'tmp', 'panel-horizontal-bound-20261221', 'evidence');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const SID = 'panel-bound-root-session';

/** 插件夹具：镜像作者截图（2026-12-21 09:28）的溢出形状——数据取自实例
 *  在装 manifest 真值（slideblocks v1.0.1 / stand-dev v1.10.0 逐字）：
 *  · slideblocks：内置 + 通用 + Agent + 长作者名（「UniUni2000/slideblocks-skill」
 *    ＝ meta 行 nowrap 溢出源）+ 长中文描述；
 *  · stand-dev：Agent kind + 五个长项目名（scope 药丸 nowrap 塞整串项目清单）+
 *    不可达源行（GitHub 长 URL token）+ 长英文描述 + 长 skill 描述胶囊。 */
const PLUGINS_FIXTURE = {
  plugins: [
    {
      name: 'slideblocks', version: '1.0.1', author: 'UniUni2000/slideblocks-skill',
      kind: ['agent'], builtin: true,
      description: 'SlideBlocks 演示制作包——节点获得用 Slidev 从零制作/改进完整 PPT 演示（slides、deck、幻灯片）的全流程纪律。适用于做 PPT、写演示、出幻灯片、制作 slides、改进已有 deck、按 Slidev 重做演示等任务。内含 skill：slideblocks（Blocks/Decks/Recipes 全流程、执行锁、交付校验）。不适用于 HTML 卡片与社交图设计（见 Plugin Catalog 的 design-cards 插件）。组件面：无 mcp.json、无工具扩展。',
      skills: [{
        id: 'slideblocks',
        description: 'Autonomously create or improve complete, polished Slidev presentations with SlideBlocks from short requests and mixed materials including PDF, Word, web pages, Markdown, spreadsheets, images, brand assets, and PowerPoint source decks.',
      }],
      mcpServers: [], toolsExtension: null, blocked: false,
    },
    {
      name: 'stand-dev', version: '1.10.0', author: 'Stand', kind: ['agent'],
      projects: ['neblink-server', 'stand', 'stand-kai', 'stand-website', '跨设备测试'],
      description: 'Provides Stand engineering guidance. Use for SDD, Scala, web/mobile, review and QA. Includes skills: stand-dev (rules and routing). Not for general document production. No MCP or tool extensions.',
      skills: [{
        id: 'stand-dev',
        description: 'Engineering guidance for Stand. Use for SDD, bug fixes, Scala backend and actor lifecycle changes, web or mobile behavior, UI design, code review, acceptance testing, documentation, prompts, plugin sources, and explicitly authorized merge or release work. Load only the relevant domain references.',
      }],
      mcpServers: [], toolsExtension: null, blocked: false,
    },
  ],
  rejected: [],
};

// GET /api/plugins/updates 契约形状 = { sources: [...], updatable }（updatesByName
// 按 `sources[].name` 索引；sourceRowHtml 消费行内 state/source/version/detail）。
const UPDATES_FIXTURE = {
  sources: [{
    name: 'stand-dev',
    state: 'unreachable',
    source: 'github.com/MashiroKai/stand-dev',
    installedVersion: '1.10.0',
    remoteVersion: '',
    updateAvailable: false,
    detail: 'git ls-remote failed for git · https://github.com/MashiroKai/stand-dev @main (exit 128)',
  }],
  updatable: 0,
};

const GROUP_ID = 'grp-design';
const SELF_ID = 'usr-self';
const GROUPS_FIXTURE = {
  groups: [{
    groupId: GROUP_ID, title: '设计对话', memberCount: 3, selfUserId: SELF_ID,
    unreadCount: 0, lastMessage: null,
  }],
};
const GROUP_MEMBERS_FIXTURE = {
  members: [
    { userId: 'usr-alice', username: 'alice', displayName: '阿莉丝', role: 'owner' },
    { userId: SELF_ID, username: 'me', displayName: '本机', role: 'member' },
    { userId: 'usr-bob', username: 'bob', displayName: '阿波', role: 'member' },
  ],
  selfUserId: SELF_ID,
};
const GROUP_MESSAGES_FIXTURE = [
  {
    id: 'gm-1', senderId: 'usr-alice', kind: 'text', createdAt: Date.now() - 600_000,
    body: '这条设计对话的长消息：面板横向空间约束要覆盖所有面板表面——桌面控制台、手机端、各弹层与抽屉；长文本、标签、徽章、长路径与多键 chip 行必须有换行或截断策略，避免把卡片撑爆或被视口左右裁掉。',
  },
  {
    id: 'gm-2', senderId: SELF_ID, kind: 'text', createdAt: Date.now() - 300_000,
    body: '收到。本机发出的第二条长消息：群聊消息行取消 80% 上限后，长消息将横向铺满会话窗内容宽度，短消息仍按内容自适应；好友与设备窗维持既有 80% 上限不变。',
  },
];

async function bootApp(page) {
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('stand_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      }
      if (p === '/api/plugins') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLUGINS_FIXTURE) });
      }
      if (p === '/api/plugins/updates') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(UPDATES_FIXTURE) });
      }
      if (p === '/api/groups') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUPS_FIXTURE) });
      }
      if (p === `/api/groups/${GROUP_ID}/members`) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUP_MEMBERS_FIXTURE) });
      }
      if (p === '/api/groups/invites') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ incoming: [], outgoing: [] }) });
      }
      if (p === '/api/conversations' || p.startsWith('/api/conversations?')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      }
      if (p.startsWith(`/api/conversations/${GROUP_ID}/messages`)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUP_MESSAGES_FIXTURE) });
      }
      if (p === '/api/friends' || p === '/api/friends/requests') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: [], incoming: [], outgoing: [] }) });
      }
      if (p === '/api/neblink/status') {
        // 🔴 必须 loggedIn:true（含本机 device）：messages.refreshConversations 的
        // 闸门 = loggedIn()（neblink state），false ⇒ 会话列表早退清空，群行永不
        // 入列（openConversation 静默 no-op）；且 !loggedIn 会触发官网跳转。
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          loggedIn: true,
          device: { id: 'dev-self', name: 'dev-self', platform: 'windows', capabilities: {} },
          peers: [],
        }) });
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
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return; }
      if (parsed.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') {
        ws.send(JSON.stringify({
          type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0,
        }));
      }
    });
  });
  await page.goto('http://localhost:1/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

/** 横向出界量测：root 子树内 bbox 越出 root 盒（>1px）的元素清单 + 祖先链横向
 *  滚动读数 + 文档级 scrollWidth。断言三件全零 = 该面横向有界。 */
async function measureOverflow(page, rootSel) {
  return page.evaluate((rootSel) => {
    const root = document.querySelector(rootSel);
    if (!root) return { error: `root missing: ${rootSel}` };
    const pathOf = (el) => {
      let s = el.tagName.toLowerCase();
      if (el.id) s += `#${el.id}`;
      else if (el.classList.length) s += `.${[...el.classList].slice(0, 2).join('.')}`;
      return s;
    };
    const rr = root.getBoundingClientRect();
    const offenders = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const overR = r.right - rr.right;
      const overL = rr.left - r.left;
      if (Math.max(overR, overL) > 1) {
        offenders.push({
          el: el.parentElement ? `${pathOf(el.parentElement)} > ${pathOf(el)}` : pathOf(el),
          overR: Math.round(overR), overL: Math.round(overL), w: Math.round(r.width),
        });
        continue;
      }
      // 文字墨迹溢出（盒内内容横向涂出且未裁剪）：nowrap 长串缺折行/截断策略的
      // 机械形状。量法 = 文本节点 Range 几何，只认**真墨迹**——mobileLayer 44px
      // 热区 ::after 外扩盒（content:''，width calc(100%+12px) 居中）会撑大
      // scrollWidth 却零墨迹（改前 scrollWidth 量法对它假阳性 ±6px/键），Range
      // 量法天然免疫。容差 4px = 命中盒外扩（panel-spec §H3：.nb-toggle::before
      // width:max(100%,--nf-toggle-hit) 双面 ≈2px 属既定热区手法）与子像素过渡
      // 惯性；文本类内容溢出（本批实测 131/56/30/20/19px）远超该档，无豁免。
      {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const flagged = new Set();
        let tn;
        while ((tn = walker.nextNode())) {
          if (!tn.textContent || !tn.textContent.trim()) continue;
          const el = tn.parentElement;
          if (!el || flagged.has(el)) continue;
          flagged.add(el);
          const s = getComputedStyle(el);
          if (s.display === 'none' || s.visibility === 'hidden') continue;
          if (s.overflowX !== 'visible') continue; // 自身已裁剪 ⇒ 无涂出
          const pr = el.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(tn);
          const tr = range.getBoundingClientRect();
          if (tr.width === 0) continue;
          const over = Math.max(tr.right - pr.right, pr.left - tr.left);
          if (over > 4) {
            offenders.push({
              el: el.parentElement ? `${pathOf(el.parentElement)} > ${pathOf(el)}` : pathOf(el),
              inkOverX: Math.round(over), w: Math.round(pr.width),
            });
          }
        }
      }
    }
    offenders.sort((a, b) => Math.max(b.overR, b.overL) - Math.max(a.overR, a.overL));
    const scrolls = [];
    for (let n = root; n && n !== document.documentElement; n = n.parentElement) {
      if (n.scrollWidth - n.clientWidth > 1) {
        scrolls.push({ el: pathOf(n), scrollW: n.scrollWidth, clientW: n.clientWidth });
      }
    }
    return {
      vw: window.innerWidth,
      docScrollW: document.documentElement.scrollWidth,
      root: { scrollW: root.scrollWidth, clientW: root.clientWidth },
      offenderCount: offenders.length,
      offenders: offenders.slice(0, 10),
      scrolls,
    };
  }, rootSel);
}

/* ══ 插件面板：手机 375 与桌面 1440 两档零横向出界 ═══════════════════════ */

test.describe('plugins panel horizontal bound', () => {
  test.describe('mobile 390', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('expanded cards stay within viewport; page has no horizontal scroll', async ({ page }) => {
      await bootApp(page);
      await openHubPage(page, 'plugins');
      const pane = page.locator('.mobile-page[data-page="plugins"] .canvas-tab-pane[data-tab-id="plugins"]');
      await expect(pane).toHaveCount(1);
      const cards = page.locator('.plugins-card');
      await expect(cards).toHaveCount(2);
      // 展开两张卡（长项目清单 scope 药丸 + 不可达源行 + 长描述全在场）
      for (let i = 0; i < 2; i++) await cards.nth(i).locator('.plugins-card-head').click();
      await expect(page.locator('.plugins-card .plugins-item-detail:not([hidden])')).toHaveCount(2);
      // 源行异步腿到场（长 GitHub URL token 的不可达详情）
      await expect(page.locator('.plugins-source-detail:not([hidden])')).toHaveCount(1);
      await page.waitForTimeout(200);

      const m = await measureOverflow(page, '.mobile-page[data-page="plugins"]');
      await page.screenshot({ path: join(EVIDENCE_DIR, 'plugins-mobile-390.png'), fullPage: true });
      expect(m.docScrollW, `doc scrollWidth ${m.docScrollW} > viewport ${m.vw}`).toBeLessThanOrEqual(m.vw + 1);
      expect(m.scrolls, `页内存在可横向平移的滚动体：${JSON.stringify(m.scrolls)}`).toEqual([]);
      expect(m.offenders, `横向出界/涂出元素 ${m.offenderCount} 个：${JSON.stringify(m.offenders, null, 1)}`).toEqual([]);
    });
  });

  test.describe('desktop 1440', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('expanded cards stay within pane; page has no horizontal scroll', async ({ page }) => {
      await bootApp(page);
      // 幂等开面（禁 #agents-btn 裸点击：pane 在场且 active 时点击 = state-2 toggle off，
      // 会把面关掉——registerCanvasPanelButton 四态机语义）。openPlugins：
      // canvas 关 → 开 canvas；有页签 → 激活；无 → openTab。
      await page.evaluate(() => import('/js/plugins.js').then((m) => m.openPlugins()));
      const pane = page.locator('.canvas-tab-pane[data-tab-id="plugins"]');
      await expect(pane).toHaveCount(1);
      const cards = page.locator('.plugins-card');
      await expect(cards).toHaveCount(2);
      for (let i = 0; i < 2; i++) await cards.nth(i).locator('.plugins-card-head').click();
      await expect(page.locator('.plugins-card .plugins-item-detail:not([hidden])')).toHaveCount(2);
      await expect(page.locator('.plugins-source-detail:not([hidden])')).toHaveCount(1);
      await page.waitForTimeout(200);

      const m = await measureOverflow(page, '.canvas-tab-pane[data-tab-id="plugins"]');
      await page.screenshot({ path: join(EVIDENCE_DIR, 'plugins-desktop-1440.png'), fullPage: false });
      expect(m.docScrollW, `doc scrollWidth ${m.docScrollW} > viewport ${m.vw}`).toBeLessThanOrEqual(m.vw + 1);
      expect(m.scrolls, `页内存在可横向平移的滚动体：${JSON.stringify(m.scrolls)}`).toEqual([]);
      expect(m.offenders, `横向出界/涂出元素 ${m.offenderCount} 个：${JSON.stringify(m.offenders, null, 1)}`).toEqual([]);
    });
  });
});

/* ══ 群聊会话窗：消息行横向铺满（好友/设备窗维持 80% 上限）═════════════════ */

/** 原子开窗 + 量测：开窗、等消息行渲染、读数在**窗体在场的同一 JS tick** 内完成，
 *  读数对象经 waitForFunction 返回（改前取证：mock 环境里窗体可在开窗后被会话桥
 *  对账腿收走——开窗瞬间读数可得、随后 DOM 消失；量测原子化对拆卸时序免疫）。
 *  同时暂存 `#fm-chat-overlay` 全量 outerHTML 供证据复挂截图。 */
async function openGroupAndMeasure(page) {
  // 重试循环在 Node 侧（waitForFunction 对异步回调 + interval 轮询的解析不可靠，
  // 实测单次执行即以 null 收场）；每轮 = 一次 page.evaluate 原子尝试（开窗 →
  // 窗体在场窗口期内等消息渲染 → 读数），返回 null 就稍候再来。全程诊断留痕。
  await page.evaluate(() => { window.__boundLog = []; window.__boundTried = false; });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const r = await page.evaluate(async (gid) => {
      const log = (window.__boundLog = window.__boundLog || []);
      const mark = (phase, extra) => log.push({ phase, ...extra });
      try {
        const m = await import('/js/messages.js');
        // 残影清理：**曾成功开过窗**且窗体已被收走（overlay 不在、模块态还挂着）⇒
        // closeChat 复位模块态，否则 openConversation 早退守卫永远短路。
        // 🔴 从未成功开过窗时禁 closeChat（实测：未开窗先 closeChat 会污染后续
        // 重开——每轮 no-flow 死循环；首次 no-flow = 会话列表 REST 落地前的纯竞态）。
        const overlayGone = !document.getElementById('fm-chat-overlay');
        if (window.__boundEverOpened && overlayGone) {
          try { m.closeChat({}); mark('reset-closeChat', {}); } catch { mark('reset-closeChat-throw', {}); }
        }
        window.__boundTried = true;
        await m.openConversation(gid);
        const flow = document.querySelector('.fm-flow[data-conv-kind="group"]');
        if (!flow) {
          mark('no-flow', {
            overlay: !!document.getElementById('fm-chat-overlay'),
            modal: document.querySelectorAll('.fm-modal').length,
            convRows: document.querySelectorAll('.fm-conv-row').length,
            groupRows: document.querySelectorAll('.fm-conv-row[data-group="1"]').length,
          });
          return null;
        }
        window.__boundEverOpened = true;
        // 窗体在场窗口期内等消息行渲染（loadMessages 异步腿）
        for (let i = 0; i < 80 && flow.isConnected; i++) {
          const rowEls = [...flow.querySelectorAll('.row.fm-msg')];
          const bubbles = rowEls.map((row) => row.querySelector('.bubble')).filter(Boolean);
          if (rowEls.length >= 2 && bubbles.length >= 1) {
            const cs = getComputedStyle(flow);
            const contentW = flow.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            const inRow = rowEls.filter((row) => row.classList.contains('in'));
            const target = inRow.length ? inRow[inRow.length - 1] : rowEls[rowEls.length - 1];
            const bubble = target.querySelector('.bubble');
            const rcs = getComputedStyle(target);
            const rowRect = target.getBoundingClientRect();
            const rowW = Math.round(rowRect.width);
            // 行壳内容盒 = 行宽 − 横向内距（群窗入向行含 36px 头像列内距，泡的可铺满域）
            const rowContentW = Math.round(rowRect.width - parseFloat(rcs.paddingLeft) - parseFloat(rcs.paddingRight));
            const pathOf = (el) => {
              let s = el.tagName.toLowerCase();
              if (el.id) s += `#${el.id}`;
              else if (el.classList.length) s += `.${[...el.classList].slice(0, 2).join('.')}`;
              return s;
            };
            const rr = flow.getBoundingClientRect();
            const offenders = [];
            for (const el of [flow, ...flow.querySelectorAll('*')]) {
              const s = getComputedStyle(el);
              if (s.display === 'none' || s.visibility === 'hidden') continue;
              const rect = el.getBoundingClientRect();
              if (rect.width === 0 && rect.height === 0) continue;
              const overR = rect.right - rr.right;
              const overL = rr.left - rect.left;
              if (Math.max(overR, overL) > 1) {
                offenders.push({ el: pathOf(el), overR: Math.round(overR), overL: Math.round(overL) });
                continue;
              }
              // 墨迹 = 文本节点 Range 几何（真文字涂出才算；mobileLayer 44px 热区
              // ::after（content:''）撑 scrollWidth 属零墨迹手法，不判罚，同
              // measureOverflow 的量法注记）。
              if (s.overflowX !== 'visible') continue;
              const pr = el.getBoundingClientRect();
              for (const tn of el.childNodes) {
                if (tn.nodeType !== Node.TEXT_NODE || !tn.textContent || !tn.textContent.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(tn);
                const tr = range.getBoundingClientRect();
                if (tr.width === 0) continue;
                const over = Math.max(tr.right - pr.right, pr.left - tr.left);
                if (over > 4) { offenders.push({ el: pathOf(el), inkOverX: Math.round(over) }); break; }
              }
            }
            window.__boundOverlayHtml = document.getElementById('fm-chat-overlay')?.outerHTML || '';
            mark('measured', { msgCount: rowEls.length, contentW: Math.round(contentW) });
            return {
              contentW: Math.round(contentW),
              rowW,
              rowContentW,
              bubbleW: bubble ? Math.round(bubble.getBoundingClientRect().width) : 0,
              rowMaxW: getComputedStyle(target).maxWidth,
              msgCount: rowEls.length,
              offenderCount: offenders.length,
              offenders: offenders.slice(0, 8),
              overlayStashed: !!window.__boundOverlayHtml,
            };
          }
          await new Promise((res) => setTimeout(res, 50));
        }
        mark('flow-lost-or-no-msgs', { connected: flow.isConnected, rows: flow.querySelectorAll('.row.fm-msg').length });
        return null;
      } catch (e) {
        mark('throw', { err: String(e && e.message || e).slice(0, 120) });
        return null;
      }
    }, GROUP_ID);
    if (r) return r;
    await page.waitForTimeout(300);
  }
  const log = await page.evaluate(() => window.__boundLog || []).catch(() => ['log-unreadable']);
  throw new Error(`开窗量测超时；诊断=${JSON.stringify(log)}`);
}

/** 证据截图：用窗体在场瞬间暂存的 overlay 原文复挂（拆卸后仍可出图）。
 *  复挂 = 同一渲染产物原样重放，几何由同一 CSS 现算，非手造画面。 */
async function snapshotGroupEvidence(page, name) {
  await page.evaluate((html) => {
    document.getElementById('panel-bound-evidence-host')?.remove();
    if (!html) return;
    const host = document.createElement('div');
    host.id = 'panel-bound-evidence-host';
    host.innerHTML = html;
    document.body.appendChild(host);
  }, await page.evaluate(() => window.__boundOverlayHtml || ''));
  await page.screenshot({ path: join(EVIDENCE_DIR, name) });
  await page.evaluate(() => document.getElementById('panel-bound-evidence-host')?.remove());
}

test.describe('group chat messages fill the window', () => {
  test.describe('desktop 1280', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('long group message row fills the flow width', async ({ page }) => {
      await bootApp(page);
      const r = await openGroupAndMeasure(page);
      expect(r, '开窗量测超时（窗体未出现或消息未渲染）').toBeTruthy();
      await snapshotGroupEvidence(page, 'group-chat-desktop-1280.png');
      // 群聊行 max-width = 100%（铺满），长消息行占满流内容宽
      expect(r.rowMaxW, JSON.stringify(r)).toBe('100%');
      expect(r.rowW, `行壳未铺满：${JSON.stringify(r)}`).toBeGreaterThanOrEqual(r.contentW * 0.95);
      // 泡吃满行壳可用宽（行壳含 36px 头像列内距 ⇒ 以行壳内容盒为基准）
      expect(r.bubbleW, `泡未吃满行壳可用宽：${JSON.stringify(r)}`).toBeGreaterThanOrEqual(r.rowContentW * 0.95);
      expect(r.offenders, `横向出界/涂出元素 ${r.offenderCount} 个：${JSON.stringify(r.offenders, null, 1)}`).toEqual([]);
    });
  });

  test.describe('mobile 390', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('long group message row fills the flow width (mobile)', async ({ page }) => {
      await bootApp(page);
      const r = await openGroupAndMeasure(page);
      expect(r, '开窗量测超时（窗体未出现或消息未渲染）').toBeTruthy();
      await snapshotGroupEvidence(page, 'group-chat-mobile-390.png');
      expect(r.rowMaxW, JSON.stringify(r)).toBe('100%');
      expect(r.rowW, `行壳未铺满：${JSON.stringify(r)}`).toBeGreaterThanOrEqual(r.contentW * 0.95);
      expect(r.bubbleW, `泡未吃满行壳可用宽：${JSON.stringify(r)}`).toBeGreaterThanOrEqual(r.rowContentW * 0.95);
      expect(r.offenders, `横向出界/涂出元素 ${r.offenderCount} 个：${JSON.stringify(r.offenders, null, 1)}`).toEqual([]);
    });
  });
});
