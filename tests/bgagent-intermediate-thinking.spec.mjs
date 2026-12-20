// bgagent-intermediate-thinking.spec.mjs — delegate 详情面板：工具调用之间的思考回合可见
//
// 钉三件事（真实产品前端 src/main/resources/web + 真 WS 分发链）：
//   H1 历史重放：.ui.json 里「无正文、仅 thinking」的 Ai 行（ProcessRecorder 在
//      agentToolEnd 冲刷的形态）必须渲染为工具卡之间的折叠思考行（沿用既有
//      `.row.ai.thinking-row` / `.thinking-bubble` 折叠口径，内容 display:none、标签
//      「思考过程」、整行可见高度 > 0），不被吞掉；
//   H2 流式期间：agentThinking → agentTool* → agentThinking → agentTool* 每段思考
//      留在各自工具卡上方（流式段标签「思考中…」，工具边界后转「思考过程」）；
//   H3 刷新一致：工具轮落盘（历史含等量 ai thinking 行）后重开/刷新，行分类顺序、
//      思考行数与折叠口径与刷新前流式态一致。
//
// 用法：node tests/bgagent-intermediate-thinking.spec.mjs
// （无端口监听：静态资源与 WS 全走 Playwright route/routeWebSocket 拦截。）
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};
const ROOT_SID = 'delegate-ithink-root';
const SID = 'delegate-stand-ithink-9f1c2a7e';
const AGENT = 'ithink';
const ORIGIN = 'http://localhost:8899';

let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

// 历史夹具 = 修复后 ProcessRecorder 对两个「纯 thinking→工具」轮的落盘形态
// （AppendUiMessages 直写：Ai 在上、Tool 在下）。
const historyRows = [
  { type: 'user', text: '任务：排查后台批详情里丢失的中间思考', timestamp: 1000 },
  { type: 'ai', text: '', thinking: '第一段思考：先看进程与批状态。', timestamp: 2000 },
  { type: 'tool', label: 'Bash', summary: '3 行输出', content: 'a\nb\nc', status: 'ok' },
  { type: 'ai', text: '', thinking: '第二段思考：再读日志确认。', timestamp: 3000 },
  { type: 'tool', label: 'Read', summary: '读取 delegate 面板', content: 'file body', status: 'ok' },
];

async function bootApp(page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('nebflow_token', 'e2e-token');
      localStorage.setItem('nebflow_locale', 'zh-CN');
      localStorage.setItem('stand_sw', '0');
    } catch { /* noop */ }
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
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
      sessions: [{ id: ROOT_SID, name: 'root', agentName: 'Nebula' }, { id: SID, name: AGENT, agentName: AGENT }],
      folders: [],
      activeId: ROOT_SID,
    });
    config(); sessions();
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'getConfig') config();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sessions();
      else if (msg.type === 'getActiveAgents') send({ type: 'activeAgents', agents: [] });
      else if (msg.type === 'getModelOptions') send({ type: 'modelOptions', options: [], current: '' });
      else if (msg.type === 'getHistory') {
        send({
          type: 'historyPage',
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          messages: historyRows,
          total: historyRows.length,
          offset: 0,
          hasMore: false,
        });
      }
    });
  });
  await page.goto(ORIGIN + '/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, ROOT_SID, { timeout: 20000 });
  await page.waitForTimeout(400);
}

const inject = (page, obj) => page.evaluate(async (o) => {
  const s = (await import('/js/state.js')).default;
  s.ws.onmessage({ data: JSON.stringify(o) });
}, obj);

const openPopup = async (page) => {
  await page.evaluate(async ([sid, name]) => {
    const m = await import('/js/bgAgentPopup.js');
    m.openStepPopup(sid, name, name);
  }, [SID, AGENT]);
  await page.waitForSelector('.bgagent-overlay .flow-agent-chat .row', { timeout: 15000 });
  await page.waitForTimeout(900);
};

const READ = `(() => {
  const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
  if (!chat) return null;
  const rows = [...chat.querySelectorAll('.row')].map((el) => {
    const thinking = el.querySelector('.thinking-bubble');
    // 历史重放行（persistence.js）把文案直接写在 .thinking-label 上；live 行有内层
    // .thinking-label-text。两者是同一既有组件口径，读数取其一。
    const label = el.querySelector('.thinking-label-text') || el.querySelector('.thinking-label');
    const content = el.querySelector('.thinking-content');
    const rect = el.getBoundingClientRect();
    return {
      kind: thinking ? 'thinking' : el.classList.contains('row-user') || el.querySelector('.bubble.user') ? 'user'
        : el.querySelector('.tool-card') || el.classList.contains('tool-row') ? 'tool' : 'other',
      cls: String(el.className || ''),
      visibleH: Math.round(rect.height * 10) / 10,
      display: getComputedStyle(el).display,
      thinkingLabel: label ? label.textContent : null,
      thinkingContentDisplay: content ? getComputedStyle(content).display : null,
      thinkingText: content ? (content.textContent || '').slice(0, 40) : null,
      toolLabel: (el.querySelector('.tool-name') || el.querySelector('.tool-card') || el).textContent.slice(0, 30),
    };
  });
  return { rowCount: rows.length, rows };
})()`;

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console.error: ' + m.text().slice(0, 200)); });

  await bootApp(page);
  await openPopup(page);

  // ── H1 历史重放：工具卡之间的纯 thinking 行必须可见（折叠口径） ──────────
  const initial = await page.evaluate(READ);
  const kinds0 = initial.rows.map((r) => r.kind);
  ok('H1 历史重放行序 = user, thinking, tool, thinking, tool',
    JSON.stringify(kinds0) === JSON.stringify(['user', 'thinking', 'tool', 'thinking', 'tool']),
    `kinds=${kinds0.join(',')}`);
  const thinkingRows0 = initial.rows.filter((r) => r.kind === 'thinking');
  ok('H1 两条中间思考行均渲染（非 0）', thinkingRows0.length === 2, `count=${thinkingRows0.length}`);
  ok('H1 思考行可见高度 > 0 且未被整行隐藏',
    thinkingRows0.every((r) => r.visibleH > 0 && r.display !== 'none'),
    `heights=${thinkingRows0.map((r) => r.visibleH).join(',')}`);
  ok('H1 折叠口径：标签「思考过程」+ 内容 display:none',
    thinkingRows0.every((r) => r.thinkingLabel === '思考过程' && r.thinkingContentDisplay === 'none'),
    JSON.stringify(thinkingRows0.map((r) => [r.thinkingLabel, r.thinkingContentDisplay])));
  ok('H1 思考行落在两工具卡之间（DOM 顺序）',
    kinds0.indexOf('thinking') > kinds0.indexOf('user')
      && kinds0.indexOf('thinking') < kinds0.lastIndexOf('tool'),
    `kinds=${kinds0.join(',')}`);

  // ── H2 流式期间：思考→工具→思考→工具 每段思考都留在各自工具卡上方 ──────
  const base = { agentId: SID, nodeSessionId: SID, rootSessionId: ROOT_SID, sessionId: SID };
  await inject(page, { type: 'agentStart', ...base, name: AGENT, taskDescription: '排查' });
  await inject(page, { type: 'agentThinking', ...base, delta: '第三段思考：流式期间先看 A。' });
  await page.waitForTimeout(160);
  await inject(page, { type: 'agentThinking', ...base, delta: ' 继续。' });
  await page.waitForTimeout(220);
  const liveThink = await page.evaluate(READ);
  const lastLive = liveThink.rows[liveThink.rows.length - 1];
  ok('H2 流式思考行在底部可见（标签「思考中…」）',
    lastLive && lastLive.kind === 'thinking' && lastLive.thinkingLabel === '思考中…' && lastLive.visibleH > 0,
    `last=${JSON.stringify(lastLive)}`);

  await inject(page, { type: 'agentToolStart', ...base, label: 'Bash' });
  await page.waitForTimeout(120);
  await inject(page, { type: 'agentToolEnd', ...base, label: 'Bash', summary: '2 行输出', content: 'x\ny', isError: false });
  await page.waitForTimeout(240);
  await inject(page, { type: 'agentThinking', ...base, delta: '第四段思考：再验证 B。' });
  await page.waitForTimeout(200);
  await inject(page, { type: 'agentToolStart', ...base, label: 'Read' });
  await page.waitForTimeout(100);
  await inject(page, { type: 'agentToolEnd', ...base, label: 'Read', summary: 'ok', content: 'body', isError: false });
  await page.waitForTimeout(260);

  const live = await page.evaluate(READ);
  const kindsLive = live.rows.map((r) => r.kind);
  const thinkLive = live.rows.filter((r) => r.kind === 'thinking');
  ok('H2 流式行序 = 每段工具轮前都有思考行（4 思考 / 4 工具）',
    thinkLive.length === 4 && kindsLive.filter((k) => k === 'tool').length === 4,
    `kinds=${kindsLive.join(',')}`);
  ok('H2 工具边界后流式思考行转为「思考过程」且保持可见（折叠）',
    thinkLive.every((r) => r.thinkingLabel === '思考过程' && r.thinkingContentDisplay === 'none' && r.visibleH > 0),
    JSON.stringify(thinkLive.map((r) => [r.thinkingLabel, r.thinkingContentDisplay, r.visibleH])));

  // ── H3 刷新（重开弹窗触发 getHistory 重放）：历史含同形 ai thinking 行 ──
  // 模拟修复后 ProcessRecorder 已把两个流式工具轮落盘（Ai(thinking) 在 Tool 上）。
  historyRows.push(
    { type: 'ai', text: '', thinking: '第三段思考：流式期间先看 A。 继续。', timestamp: 4000 },
    { type: 'tool', label: 'Bash', summary: '2 行输出', content: 'x\ny', status: 'ok' },
    { type: 'ai', text: '', thinking: '第四段思考：再验证 B。', timestamp: 5000 },
    { type: 'tool', label: 'Read', summary: 'ok', content: 'body', status: 'ok' },
  );
  await page.evaluate(async ([sid, name]) => {
    const m = await import('/js/bgAgentPopup.js');
    m.closeStepPopup();
    m.openStepPopup(sid, name, name);
  }, [SID, AGENT]);
  await page.waitForSelector('.bgagent-overlay .flow-agent-chat .row', { timeout: 15000 });
  await page.waitForTimeout(1000);
  // 若 closeStepPopup 清掉 stepViews（容器重建），读新容器。
  const refreshed = await page.evaluate(READ);
  const kindsRef = refreshed.rows.map((r) => r.kind);
  const thinkRef = refreshed.rows.filter((r) => r.kind === 'thinking');
  ok('H3 刷新后行分类序列与刷新前流式态一致',
    JSON.stringify(kindsRef) === JSON.stringify(kindsLive),
    `live=${kindsLive.join(',')} refreshed=${kindsRef.join(',')}`);
  ok('H3 刷新后中间思考行数一致（4 条，含两轮流式新增）',
    thinkRef.length === thinkLive.length && thinkRef.length === 4,
    `live=${thinkLive.length} refreshed=${thinkRef.length}`);
  ok('H3 刷新后折叠口径与流式一致（「思考过程」+ 内容 display:none + 行可见）',
    thinkRef.every((r) => r.thinkingLabel === '思考过程' && r.thinkingContentDisplay === 'none' && r.visibleH > 0),
    JSON.stringify(thinkRef.map((r) => [r.thinkingLabel, r.thinkingContentDisplay, r.visibleH])));
  const liveText = thinkLive.map((r) => r.thinkingText);
  const refText = thinkRef.map((r) => r.thinkingText);
  ok('H3 刷新后思考文本逐段保留（含流式段）',
    liveText.every((t, i) => t && refText[i] && refText[i].startsWith(t.slice(0, 8))),
    `live=${JSON.stringify(liveText)} refreshed=${JSON.stringify(refText)}`);

  ok('H4 无 pageerror / 前端异常', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(2);
});
