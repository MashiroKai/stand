// _chat-face-harness.mjs — 主会话面（聊天列 / 输入区 / 侧栏 / canvas）几何 spec 共用启动器。
//
// 用途：UI 批次审计 D 类缺口（R69 / R70 / R71）三支几何 spec 的同一份 boot ——
//   · 静态文件面 = 本仓真 web 树（page.route 从磁盘注入，不起本地端口）；
//   · 数据面 = WS 帧桩（configData / sessionList / historyPage），零后端、零 sbt；
//   · 零宿主实例依赖：不碰 :6138 / :8080 / :8097（审计与生产实例零风险）。
//
// 🔴 诚实申报：这里不是生产服务端，是帧镜像；断言面 = 真实浏览器 + 真实模块图 +
//   真实 CSS + 真实几何（getBoundingClientRect / getComputedStyle 读数），不靠肉眼。

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 被测 web 树：缺省 = 本仓；CHATFACE_WEB_ROOT 可指到导出树跑「改前腿」。 */
export const WEB = process.env.CHATFACE_WEB_ROOT
  ? normalize(process.env.CHATFACE_WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');

export const SID = 'chat-face-geom-session';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

/** 历史夹具：user/ai 交替 n 轮（lastRole 可追加一条指定角色的末条）。 */
export function historyFixture(n = 8, { lastRole = 'ai' } = {}) {
  const now = Date.now();
  const out = [];
  for (let i = 0; i < n; i++) {
    const ai = i % 2 === 0;
    out.push({
      type: ai ? 'ai' : 'user',
      text: ai
        ? `<report>\n第 ${i + 1} 条助手消息：用于撑出可滚消息列并量末条气泡几何。\n</report>`
        : `第 ${i + 1} 条用户消息：收到。`,
      timestamp: now - 600_000 + i * 10_000,
    });
  }
  const last = out[out.length - 1];
  if (lastRole && last.type !== lastRole) {
    out.push({
      type: lastRole,
      text: lastRole === 'user'
        ? '末条用户消息：本批判定对象。'
        : '<report>\n末条助手消息：本批判定对象。\n</report>',
      timestamp: now,
    });
  }
  return out;
}

/**
 * 启动主会话面并等到消息列落地。
 * @param {import('@playwright/test').Page} page
 * @param {{history?: any[], onWsRoute?: (ws: any) => void}} [opts]
 *   `onWsRoute`（可选，零回归）：拿到 WS 桩的 route 句柄 ⇒ 测试可在 boot 之后
 *   **主动推帧**（如 `{type:'askUser', …}`）驱动真实 onMessage 分支 —— askuser-media
 *   批 2026-11-18 为「真 ask 卡」验收加的可选钩子；既有调用方不传 = 逐字不变。
 */
const FAULT_MUTATIONS = {
  text: ['chat.js', 'fillOptionText(body, label, desc, true);', "fillOptionText(body, label, desc, true); body.querySelector('.option-text').addEventListener('click', e => e.stopPropagation());"],
  blank: ['chat.js', "btn.className = 'option-btn';", "btn.className = 'option-btn'; btn.addEventListener('click', e => { if (e.target === btn) e.stopImmediatePropagation(); });"],
  swipe: ['popArtifacts.js', 'Math.abs(dx) > 38', 'Math.abs(dx) > 10000'],
  expand: ['popArtifacts.js', "pill.addEventListener('click', () => setExpanded(!expanded));", "pill.addEventListener('click', () => {});"],
  keyboard: ['popArtifacts.js', 'if (!stack.suppressClick) openItem(items[front], front);', 'if (!stack.suppressClick) return;'],
};

function startWebServer({ agentName, sessionKind } = {}) {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (p === '/api/sessions') {
        const row = { id: SID, name: 'root' };
        if (agentName !== undefined) row.agentName = agentName;
        if (sessionKind) row.sessionKind = sessionKind;
        res.end(JSON.stringify({ sessions: [row], activeId: SID }));
      } else {
        res.end('{}');
      }
      return;
    }
    const file = normalize(join(WEB, p));
    if (file !== WEB && !file.startsWith(WEB + sep)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    try {
      let body = readFileSync(file);
      const fault = process.env.ASK_HIT_FAULT;
      if (fault && FAULT_MUTATIONS[fault] && p.endsWith('/' + FAULT_MUTATIONS[fault][0])) {
        const [, from, to] = FAULT_MUTATIONS[fault];
        const text = body.toString();
        if (text.split(from).length !== 2) throw new Error(`Fault ${fault}: expected exactly one injection site`);
        body = Buffer.from(text.replace(from, to));
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

/**
 * Boot the real web app against a stubbed WS.
 *
 * `sessionKind`（等级泄露修复批 2026-12-11 · temp 面回归）：带给会话列表与
 * `#main[data-session-kind]`，让可见面判据（`sessionKindOf` 一族 +
 * botMode.css 的 `#main[data-session-kind="temp"]` 显隐规则）按真实临时会话形态
 * 生效。缺省 undefined ⇒ 与改前逐字一致（存量 spec 零影响）。
 *
 * `agentName`（2026-12-13 二批 · 真机形态腿；🔴 2026-12-14 真机形态批改缺省）：
 * 会话的 **说话人身份**——`agentName` 与 `ROOT_AGENT_KEY`（`Nebula`）相等的会话就是
 * 根 Agent 会话（bot 绑定也照样是根）：`isRootAgentSession` / `isReportDisciplineFace`
 * 的身份分量读它。缺省分两档：
 *   · `sessionKind === 'temp'` ⇒ **真机形态**：会话行**不带** `agentName`（实读
 *     `sessions/_index.json`：temp 行 127 条、带 agentName 的 0 条——真机 temp 的
 *     身份事实只有清单行的 `sessionKind: 'temp'`）。此前缺省 `'Nebula'` 把 temp
 *     建模成根 Agent 的会话，#4754 的「真机不生效」正是被这层夹具假象遮住。
 *   · 其余（无 sessionKind 的根会话 / bot 壳根会话——后者本就是真机形态，见索引行
 *     `d7c3cb54`）⇒ 缺省 `'Nebula'`（40+ 存量 spec 的既有模型，零波及）。
 * 显式传 `agentName`（含 `null`）恒尊重调用者：根会话用例请显式带 `'Nebula'`；
 * 非根会话（bot 窗 / delegate）用别的名字才能复现「裸文本必须可见」。
 *
 * `viewport`（2026-12-13 二批 · 手机端腿）：真机 393×852 档。缺省 1280×800（Playwright
 * 缺省），存量 spec 零影响。
 *
 * `historyReplies`（真机形态批 2026-12-14 · 重放腿隔离）：WS 桩回答 `getHistory` 的
 * **次数**。缺省 undefined = 不限次（存量 spec 逐字不变）；传数字 N = 只回答**前 N 次**
 * ——重放腿用例（temp-real-shape-three-legs）在种缓冲前把额度耗到 0，`resetChatForActiveSession`
 * 的 tracked `getHistory` 回帧（会按 requestId 对账后**整帧重渲**）就不再把刚渲染的
 * 缓冲行洗掉（无回帧 = matchHistoryResponse 对账悬着，DOM 停在缓冲渲染面）。
 *
 * `processVisible`（零块角标隐藏档批 2026-12-14 续令 · 过程可见档腿）：boot 前写
 * `nebflow_mainNonReport = '1'`（= 设置「显示过程文本」显式开）⇒ 页面不带
 * `nf-hide-main-non-report` class，零块角标/turn-header/思考行走过程可见档口径。
 * 需要过程可见档的用例**必须显式传**（作者令：不靠缺省档）；缺省 undefined = 缺省
 * 隐藏档（存量 spec 逐字不变）。
 */
export async function bootChat(page, { history = historyFixture(), onWsRoute, sessionKind, agentName, viewport, historyReplies, processVisible } = {}) {
  // temp 缺省真机形态（见上方 doc）；显式值（含 null）原样下发。
  const rowAgentName = agentName !== undefined
    ? agentName
    : (sessionKind === 'temp' ? undefined : 'Nebula');
  if (viewport) await page.setViewportSize(viewport);
  await page.addInitScript((pv) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    if (pv) localStorage.setItem('nebflow_mainNonReport', '1');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  }, processVisible === true);

  const { server, port } = await startWebServer({ agentName: rowAgentName, sessionKind });
  page.once('close', () => {
    server.closeAllConnections?.();
    server.close();
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    if (typeof onWsRoute === 'function') onWsRoute(ws);
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sessionRow = () => {
      const row = { id: SID, name: 'root' };
      if (rowAgentName !== undefined) row.agentName = rowAgentName;
      if (sessionKind) row.sessionKind = sessionKind;
      return row;
    };
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList', sessions: [sessionRow()], folders: [], activeId: SID,
    }));
    sendConfig();
    sendSessions();
    let historyRepliesLeft = historyReplies === undefined ? Infinity : historyReplies;
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') {
        if (historyRepliesLeft <= 0) return;
        historyRepliesLeft -= 1;
        ws.send(JSON.stringify({
          type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: history,
          hasMore: false, offset: 0, total: history.length,
        }));
      }
    });
  });

  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForSelector('#input-bar', { state: 'visible', timeout: 20000 });
  await page.waitForTimeout(600); // 让位反算（chat padding-bottom）落地
  // botMode 只在 botEnabled() 时写这枚 dataset；harness 的 feature 面为空，故按需
  // 手工补上与真实临时/bot 会话相同的显隐判据（缺省不补 ⇒ 存量 spec 逐字不变）。
  if (sessionKind) {
    await page.evaluate((kind) => {
      const main = document.getElementById('main');
      if (main) main.dataset.sessionKind = kind;
    }, sessionKind);
    await page.waitForTimeout(120);
  }
}

/** 主会话面几何读数（输入区链 + 邻列底缘 + 末条气泡圆角）。 */
export async function probeChatFace(page) {
  return page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return {
        left: +b.left.toFixed(2), right: +b.right.toFixed(2),
        top: +b.top.toFixed(2), bottom: +b.bottom.toFixed(2),
        width: +b.width.toFixed(2), height: +b.height.toFixed(2),
      };
    };
    const cs = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      return {
        paddingLeft: s.paddingLeft, paddingRight: s.paddingRight, paddingBottom: s.paddingBottom,
        marginLeft: s.marginLeft, marginRight: s.marginRight, marginBottom: s.marginBottom,
        maxWidth: s.maxWidth, bottom: s.bottom,
      };
    };
    const rows = [...document.querySelectorAll('#chat .row')];
    const lastRow = rows[rows.length - 1] || null;
    const lastBubble = lastRow ? lastRow.querySelector('.bubble') : null;
    const radiusOf = (el) => {
      if (!el) return null;
      const s = getComputedStyle(el);
      return {
        borderRadius: s.borderTopLeftRadius + ' ' + s.borderTopRightRadius + ' '
          + s.borderBottomRightRadius + ' ' + s.borderBottomLeftRadius,
        bottomLeft: s.borderBottomLeftRadius,
        bottomRight: s.borderBottomRightRadius,
        cls: el.className,
      };
    };
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      bodyClass: document.body.className,
      mobileLayer: document.body.classList.contains('mobile-layer'),
      main: r('#main'), chat: r('#chat'), sidebar: r('#sidebar'), canvas: r('#canvas-panel'),
      inputArea: r('#input-area'), inputBar: r('#input-bar'),
      inputAreaCss: cs('#input-area'), inputBarCss: cs('#input-bar'), mainCss: cs('#main'),
      chatPadBottom: getComputedStyle(document.getElementById('chat')).paddingBottom,
      lastRowClass: lastRow ? lastRow.className : null,
      lastBubble: radiusOf(lastBubble),
      allBubbles: [...document.querySelectorAll('#chat .bubble')].map(radiusOf),
      chatScroll: { top: document.getElementById('chat').scrollTop, h: document.getElementById('chat').scrollHeight },
    };
  });
}
