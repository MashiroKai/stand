// md-render-surfaces.spec.mjs — 批「用户可见文字全部渲染 markdown：解释弹窗修复 + 全量
// 渲染面审计」（作者令 2026-12-19 14:36「用户可见范围内的文字都应该渲染md，我看现在
// 解释弹窗还是原md」）回归闸。
//
// 驱动真实前端模块（真 marked / highlight / lucide 管线，无 stub），静态服务 + page.route
// 模拟引擎端点；不碰宿主数据、不登录、不启隔离实例。
//
// 判据：
//   M1 解释弹窗（选区解释 / Canvas 划词解释共用 showTermTipCustom → documentTermCard）：
//      标题 / 列表 / 表格 / 代码块 / 行内代码 / 粗体均渲染为 DOM；原 markdown 标记不残留；
//      回包 updateTermTipCustom 就地更新同样渲染；
//   M2 本批改到的每个面各一条 DOM 断言：
//      词条悬浮卡定义（termTip）、词条搜索详情（termSearch）、委托引用卡 brief/result/digest、
//      msg 引用牌 popover、AskUserQuestion 提问 + 选项说明（chat.showOptions）、
//      群聊提问卡（groupAskCard）、后台智能体摘要条判词理由/报告/任务书（bgAgentPopup）、
//      legacy ask 历史行（persistence restoreFromBackendHistory / restoreFromStorage）；
//   M3 解释弹窗深浅色 × 1440/390 截图（SHOTS_DIR 提供时）+ 几何：卡不出视口、页面无
//      横向滚动、宽表格/代码块在卡内横向滚动不出界。
//
// 运行：node tests/md-render-surfaces.spec.mjs
// 可选 env：SHOTS_DIR=<dir> SHOT_PREFIX=after|before
//          MD_BASELINE_REF=<git ref>  （把 11 个改动文件按该 ref 的版本提供 ⇒ 修前取证）
//          MD_CAPTURE_ONLY=1          （只截图/采证，不因修前原 md 而失败）
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, extname, join, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB_ROOT = resolve(ROOT, 'src/main/resources/web');
const FIXTURE = resolve(import.meta.dirname, 'fixtures/md-render-surfaces/harness.html');
const SHOTS_DIR = process.env.SHOTS_DIR ? resolve(process.env.SHOTS_DIR) : '';
const SHOT_PREFIX = process.env.SHOT_PREFIX || 'after';
const BASELINE_REF = process.env.MD_BASELINE_REF || '';
const CAPTURE_ONLY = process.env.MD_CAPTURE_ONLY === '1';
const MODIFIED_FILES = [
  'src/main/resources/web/css/chat.css',
  'src/main/resources/web/css/split.css',
  'src/main/resources/web/js/bgAgentPopup.js',
  'src/main/resources/web/js/chat.js',
  'src/main/resources/web/js/chat/delegateRefCard.js',
  'src/main/resources/web/js/chat/groupAskCard.js',
  'src/main/resources/web/js/chat/msgTokenChip.js',
  'src/main/resources/web/js/documentTermCard.js',
  'src/main/resources/web/js/persistence.js',
  'src/main/resources/web/js/termSearch.js',
  'src/main/resources/web/js/termTip.js',
];
const BASELINE_OVERRIDES = new Map();
if (BASELINE_REF) {
  for (const rel of MODIFIED_FILES) {
    try {
      BASELINE_OVERRIDES.set(rel, execFileSync('git', ['show', `${BASELINE_REF}:${rel}`], { cwd: ROOT }));
    } catch { /* file absent at ref: fall through to working tree */ }
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const MD = [
  '# 一级标题',
  '',
  '## 二级标题',
  '',
  '这是带 **粗体文本** 与行内代码 `const x = 1` 的说明段落。',
  '',
  '- 列表项甲',
  '- 列表项乙',
  '',
  '1. 有序一',
  '2. 有序二',
  '',
  '| 列A | 列B | 列C |',
  '| --- | --- | --- |',
  '| 甲 | 乙 | 丙 |',
  '',
  '```js',
  'function hello() { return 42; }',
  '```',
].join('\n');

const BRIEF_MD = [
  '## 二级标题',
  '',
  '这是带 **粗体文本** 与行内代码 `const x = 1` 的说明段落。',
  '',
  '- 列表项甲',
  '- 列表项乙',
  '',
  '| 列A | 列B |',
  '| --- | --- |',
  '| 甲 | 乙 |',
].join('\n');

const MD2 = '## 更新标题\n\n- 更新项 **强调**\n\n> 引用行 `updated()`';

const RAW_MARKERS = ['# 一级标题', '**粗体文本**', '| --- |', '```js'];

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === '/__md-surfaces__.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(readFileSync(FIXTURE));
    return;
  }
  const relWeb = pathname.replace(/^\/+/, '');
  const relRepo = `src/main/resources/web/${relWeb}`;
  const override = BASELINE_OVERRIDES.get(relRepo);
  if (override) {
    res.writeHead(200, { 'Content-Type': MIME[extname(relWeb)] || 'application/octet-stream' });
    res.end(override);
    return;
  }
  const file = resolve(WEB_ROOT, relWeb);
  if (!file.startsWith(WEB_ROOT + sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let failures = 0;
let passes = 0;
const check = (ok, name, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ' ' + JSON.stringify(detail) : ''}`);
  if (ok) passes++;
  else failures++;
};

const browser = await chromium.launch({ headless: true });
const errors = [];

async function newPage({ width = 1440, height = 900, theme = 'light' } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme === 'dark' ? 'dark' : 'light',
    hasTouch: width <= 480,
    isMobile: width <= 480,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e.message)));
  await page.route('https://**/*', (r) => r.abort());
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname;
    if (p === '/api/wiki/terms/lookup') {
      return route.fulfill({ json: { available: true, results: [{
        name: '术语甲',
        definition: MD,
        doc: { project: 'stand', rel: 'GRID.md' },
        source: 'GRID.md',
        aliases: [],
        tags: null,
        refs: [],
        anchor: '术语甲',
        line: 1,
        updated_at: '2026-12-19',
      }] } });
    }
    if (p === '/api/wiki/terms/stats') return route.fulfill({ json: { available: true, last_rebuild: '2026-12-19T00:00:00' } });
    if (p === '/api/wiki/terms') {
      return route.fulfill({ json: { available: true, terms: [{
        name: '术语甲',
        definition: MD,
        doc: { project: 'stand', rel: 'GRID.md' },
        source: 'GRID.md',
        aliases: [],
      }], total: 1 } });
    }
    if (p === '/api/wiki/term') {
      return route.fulfill({ json: { resolved: true, term: { name: '术语甲', definition: MD, rel: 'GRID.md' } } });
    }
    if (p === '/api/delegates/delegate-md-harness/card') {
      return route.fulfill({ json: {
        found: true,
        id: 'delegate-md-harness',
        name: '测试委托',
        title: '委托摘要标题',
        executor: 'nebflow',
        project: 'stand',
        taskNo: '9999',
        createdAt: 1766100000000,
        completedAt: 1766100100000,
        status: 'completed',
        briefPresent: true,
        taskRowPresent: true,
        brief: `${BRIEF_MD}\n\n- 任务书第 **二** 段`, // keep <=12 lines so clamp keeps table
        resultSummary: '最近结果 **加粗** 与 `code()`',
      } });
    }
    if (p === '/api/delegates/delegate-md-harness/card/digest') {
      return route.fulfill({ json: { state: 'ready', title: '小模型标题', summary: '摘要 **重点** 与 `digest()`', source: 'llm' } });
    }
    if (p === '/api/delegates/delegate-md-harness') {
      return route.fulfill({ json: {
        record: { title: '任务 **标题**', reportDetail: MD, plugins: [] },
        verdict: { verdict: 'completed', reason: '判词 **理由** 与 `why()`' },
        task: { title: '任务 **标题**' },
      } });
    }
    if (p === '/api/delegates/delegate-md-harness/children') {
      return route.fulfill({ json: { delegateId: 'delegate-md-harness', count: 0, children: [] } });
    }
    if (p === '/api/sessions/msg-token/deadbeef-000001') {
      return route.fulfill({ json: {
        found: true,
        text: MD,
        ts: 1766100000000,
        sessionId: 'other-session',
        sessionName: '引用来源会话',
      } });
    }
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(({ theme }) => {
    localStorage.setItem('nebflow_token', 'test-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('nebflow_theme', theme);
    localStorage.setItem('neblink_theme', theme);
  }, { theme });
  await page.goto(`${BASE}/__md-surfaces__.html`);
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
  await page.addStyleTag({ content: '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }' });
  return { context, page };
}

/** 断言容器内 markdown 已渲染为预期 DOM（h1/h2/strong/行内 code/ul/ol/li/table/th/td/pre code）。 */
async function assertMarkdownDom(page, selector, label, {
  requireHeading = true,
  requireH1 = true,
  requireStrong = true,
  requireInline = true,
  requireLists = true,
  requireOrdered = true,
  requireTable = true,
  requirePre = true,
  strongText = '粗体文本',
  inlineText = 'const x = 1',
} = {}) {
  const dom = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { missing: true };
    const cs = getComputedStyle(root);
    const out = {
      missing: false,
      cls: root.className,
      text: root.textContent || '',
      whiteSpace: cs.whiteSpace,
      h1: Array.from(root.querySelectorAll('h1')).map(e => e.textContent.trim()),
      h2: Array.from(root.querySelectorAll('h2')).map(e => e.textContent.trim()),
      strong: Array.from(root.querySelectorAll('strong')).map(e => e.textContent.trim()),
      inlineCode: Array.from(root.querySelectorAll('code')).filter(c => !c.closest('pre')).map(e => e.textContent.trim()),
      ul: root.querySelectorAll('ul').length,
      ol: root.querySelectorAll('ol').length,
      li: Array.from(root.querySelectorAll('li')).map(e => e.textContent.trim()),
      table: root.querySelectorAll('table').length,
      th: Array.from(root.querySelectorAll('th')).map(e => e.textContent.trim()),
      td: Array.from(root.querySelectorAll('td')).map(e => e.textContent.trim()),
      pre: Array.from(root.querySelectorAll('pre')).map(e => e.textContent.trim()),
      blockquote: root.querySelectorAll('blockquote').length,
    };
    return out;
  }, selector);
  if (dom.missing) {
    if (!CAPTURE_ONLY) check(false, `${label} root missing`, { selector });
    return dom;
  }
  const rawPresent = RAW_MARKERS.filter(m => dom.text.includes(m));
  const ok = !rawPresent.length
    && (!requireStrong || dom.strong.includes(strongText))
    && (!requireInline || dom.inlineCode.some(c => c.includes(inlineText)))
    && (!requireLists || (dom.li.includes('列表项甲') && dom.li.includes('列表项乙') && dom.ul >= 1 && (!requireOrdered || (dom.li.includes('有序一') && dom.ol >= 1))))
    && (!requireTable || (dom.table >= 1 && dom.th.includes('列A') && dom.th.includes('列B') && dom.td.includes('甲') && dom.td.includes('乙')))
    && (!requirePre || dom.pre.some(p => p.includes('function hello()')))
    && dom.whiteSpace === 'normal'
    && (!requireHeading || ((!requireH1 || dom.h1.includes('一级标题')) && dom.h2.length > 0));
  if (!CAPTURE_ONLY) check(ok, label, { rawPresent, h1: dom.h1, h2: dom.h2, strong: dom.strong, inlineCode: dom.inlineCode, li: dom.li, table: dom.table, th: dom.th, td: dom.td, pre: dom.pre, whiteSpace: dom.whiteSpace });
  return dom;
}

try {
  if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

  // ── M1 + M3：解释弹窗（showTermTipCustom / updateTermTipCustom）─────────────
  for (const width of [1440, 390]) {
    for (const theme of ['light', 'dark']) {
      const { context, page } = await newPage({ width, height: width === 390 ? 844 : 900, theme });
      await page.evaluate((md) => window.__api.explain(md), MD);
      await page.waitForSelector('.document-term-card .document-term-summary');
      const label = `explain popup ${width} ${theme}`;
      if (width === 1440 && theme === 'light') {
        await assertMarkdownDom(page, '.document-term-card .document-term-summary', `${label} rendered`);
        const updated = await page.evaluate((md) => window.__api.explainUpdate(md), MD2);
        const updDom = await page.evaluate(() => {
          const root = document.querySelector('.document-term-summary');
          return {
            h2: root.querySelector('h2')?.textContent || '',
            strong: Array.from(root.querySelectorAll('strong')).map(e => e.textContent),
            blockquote: root.querySelectorAll('blockquote').length,
            raw: root.textContent || '',
          };
        });
        check(updated === true && updDom.h2 === '更新标题' && updDom.strong.includes('强调') && updDom.blockquote >= 1 && !updDom.raw.includes('# 更新标题'),
          'explain popup update renders markdown', updDom);
        await page.evaluate((md) => window.__api.explain(md), MD);
        await page.waitForFunction(() => {
          const el = document.querySelector('.document-term-summary');
          return el && (el.querySelector('h1') || (el.textContent || '').includes('# 一级标题'));
        });
      }
      const geom = await page.evaluate(() => {
        const card = document.querySelector('.document-term-card');
        const summary = document.querySelector('.document-term-summary');
        const r = card.getBoundingClientRect();
        const sr = summary.getBoundingClientRect();
        const tables = Array.from(summary.querySelectorAll('.md-table-wrap, table')).map(el => {
          const wrap = el.closest('.md-table-wrap');
          const target = wrap || el;
          return { scrollW: target.scrollWidth, clientW: target.clientWidth, overflowX: getComputedStyle(target).overflowX };
        });
        const pres = Array.from(summary.querySelectorAll('pre')).map(el => ({ scrollW: el.scrollWidth, clientW: el.clientWidth, overflowX: getComputedStyle(el).overflowX }));
        return {
          card: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
          summaryRight: sr.right,
          vw: window.innerWidth,
          vh: window.innerHeight,
          docScrollW: document.documentElement.scrollWidth,
          tables,
          pres,
        };
      });
      const inViewport = geom.card.left >= -1 && geom.card.top >= -1 && geom.card.right <= geom.vw + 1 && geom.card.bottom <= geom.vh + 1;
      const noPageOverflow = geom.docScrollW <= geom.vw + 1;
      const internalScroll = [...geom.tables, ...geom.pres].every(x => x.scrollW <= x.clientW + 1 || x.overflowX === 'auto' || x.overflowX === 'scroll');
      check(inViewport && noPageOverflow && internalScroll, `${label} geometry`, geom);
      check(await page.evaluate(() => document.querySelector('.document-term-summary')?.classList.contains('md-body') === true), `${label} md-body class`);
      if (SHOTS_DIR) {
        await page.screenshot({ path: join(SHOTS_DIR, `${SHOT_PREFIX}-explain-${width}-${theme}.png`), fullPage: true });
      }
      await context.close();
    }
  }

  // ── M2：本批改到的每个面各一条 DOM 断言（1440 light）────────────────────────
  {
    const { context, page } = await newPage({ width: 1440, height: 900, theme: 'light' });
    await page.evaluate(() => window.__api.reset());

    // 词条悬浮卡定义
    await page.evaluate(() => window.__api.reset());
    await page.evaluate(() => window.__api.termTip());
    await assertMarkdownDom(page, '.document-term-card .document-term-summary', 'termTip definition renders markdown');

    // 词条搜索详情
    await page.evaluate(() => window.__api.reset());
    await page.evaluate(() => window.__api.termSearch());
    await assertMarkdownDom(page, '.nf-term-detail-def', 'termSearch detail renders markdown');

    // 委托引用卡 brief / result / digest
    await page.evaluate(() => window.__api.reset());
    await page.evaluate(() => window.__api.delegateRef());
    await assertMarkdownDom(page, '.delegate-ref-pop-brief', 'delegateRef brief renders markdown', { requireH1: false, requireLists: true, requireOrdered: false, requireTable: true, requirePre: false });
    const delExtra = await page.evaluate(() => {
      const brief = document.querySelector('.delegate-ref-pop-brief');
      const res = document.querySelector('.delegate-ref-result-text');
      const dig = document.querySelector('.delegate-ref-pop-digest-summary');
      return {
        briefClamped: brief.classList.contains('clamped'),
        resultStrong: Array.from(res.querySelectorAll('strong')).map(e => e.textContent),
        resultCode: Array.from(res.querySelectorAll('code')).map(e => e.textContent),
        digestStrong: Array.from(dig.querySelectorAll('strong')).map(e => e.textContent),
        digestCode: Array.from(dig.querySelectorAll('code')).map(e => e.textContent),
        briefRaw: brief.textContent || '',
      };
    });
    check(!delExtra.briefRaw.includes('# 一级标题') && delExtra.resultStrong.includes('加粗') && delExtra.resultCode.some(c => c.includes('code()')) && delExtra.digestStrong.includes('重点') && delExtra.digestCode.some(c => c.includes('digest()')),
      'delegateRef result+digest render markdown', delExtra);

    // msg 引用牌 popover
    await page.evaluate(() => window.__api.reset());
    await page.evaluate(() => window.__api.msgPop());
    await assertMarkdownDom(page, '.msg-token-pop-body', 'msgTokenChip popover renders markdown');

    // AskUserQuestion 提问 + 选项说明
    await page.evaluate(() => window.__api.reset());
    await page.evaluate(() => window.__api.showOptions('## 提问标题\n\n请选择 **一项**', '说明 `desc()` 与 **粗体说明**'));
    const optQ = await page.evaluate(() => {
      const q = document.querySelector('.option-box .option-q');
      const d = document.querySelector('.option-box .option-desc');
      return {
        qH2: q.querySelector('h2')?.textContent || '',
        qStrong: Array.from(q.querySelectorAll('strong')).map(e => e.textContent),
        qRaw: q.textContent || '',
        dStrong: Array.from(d.querySelectorAll('strong')).map(e => e.textContent),
        dCode: Array.from(d.querySelectorAll('code')).map(e => e.textContent),
        dRaw: d.textContent || '',
        descCls: d.className,
      };
    });
    check(optQ.qH2 === '提问标题' && optQ.qStrong.includes('一项') && !optQ.qRaw.includes('## 提问标题') && optQ.dStrong.includes('粗体说明') && optQ.dCode.some(c => c.includes('desc()')) && !optQ.dRaw.includes('**粗体说明**'),
      'showOptions option description renders markdown', optQ);

    // 群聊提问卡
    await page.evaluate(() => window.__api.reset());
    await page.evaluate(() => window.__api.groupAsk('## 群提问\n\n- 选项 **甲**'));
    const grp = await page.evaluate(() => {
      const q = document.querySelector('.fm-group-ask-q .option-q');
      return {
        h2: q.querySelector('h2')?.textContent || '',
        strong: Array.from(q.querySelectorAll('strong')).map(e => e.textContent),
        li: Array.from(q.querySelectorAll('li')).map(e => e.textContent),
        raw: q.textContent || '',
        cls: q.className,
      };
    });
    check(grp.h2 === '群提问' && grp.strong.includes('甲') && grp.li.includes('选项 甲') && !grp.raw.includes('## 群提问'), 'groupAskCard question renders markdown', grp);

    // legacy ask 历史行（两条恢复腿）
    for (const mode of ['backend', 'storage']) {
      await page.evaluate(() => window.__api.reset());
      await page.evaluate(({ mode, md }) => window.__api.legacyAsk(mode, md), { mode, md: '## 历史提问\n\n- 问 **要点**' });
      const leg = await page.evaluate(() => {
        const q = document.querySelector('#chat .bubble.user');
        if (!q) return { missing: true };
        const md = q.querySelector('.md-body') || q;
        return {
          missing: false,
          h2: md.querySelector('h2')?.textContent || '',
          strong: Array.from(md.querySelectorAll('strong')).map(e => e.textContent),
          li: Array.from(md.querySelectorAll('li')).map(e => e.textContent),
          raw: md.textContent || '',
          cls: md.className,
        };
      });
      check(!leg.missing && leg.h2 === '历史提问' && leg.strong.includes('要点') && leg.li.includes('问 要点') && !leg.raw.includes('## 历史提问'),
        `legacy ask history (${mode}) renders markdown`, leg);
    }

    // 后台智能体摘要条（判词理由 / 报告 / 任务书）
    await page.evaluate(() => window.__api.reset());
    await page.evaluate((md) => window.__api.bgPopup(md), '## 任务书\n\n- 派发 **brief**');
    const bg = await page.evaluate(() => {
      const reason = document.querySelector('.bgagent-strip-verdict-reason');
      const report = document.querySelector('.bgagent-strip-report');
      const read = (el) => el ? {
        h1: el.querySelector('h1')?.textContent || '',
        h2: el.querySelector('h2')?.textContent || '',
        strong: Array.from(el.querySelectorAll('strong')).map(e => e.textContent),
        li: Array.from(el.querySelectorAll('li')).map(e => e.textContent),
        code: Array.from(el.querySelectorAll('code')).filter(c => !c.closest('pre')).map(e => e.textContent),
        table: el.querySelectorAll('table').length,
        pre: Array.from(el.querySelectorAll('pre')).map(e => e.textContent),
        raw: el.textContent || '',
        cls: el.className,
        hidden: el.hidden,
      } : null;
      return { reason: read(reason), report: read(report) };
    });
    check(!!bg.reason && bg.reason.strong.includes('理由') && bg.reason.code.some(c => c.includes('why()')) && !bg.reason.raw.includes('**理由**'),
      'bgAgentPopup verdict reason renders markdown', bg.reason);
    check(!!bg.report && bg.report.h1.includes('一级标题') && bg.report.table >= 1 && bg.report.pre.some(p => p.includes('function hello()')) && !bg.report.raw.includes('# 一级标题'),
      'bgAgentPopup report renders markdown', bg.report);

    await context.close();
  }

  // ── M2b：后台智能体手机层任务书（手机摘要条 taskText 仅 mobile-layer 建）────
  {
    const { context, page } = await newPage({ width: 390, height: 844, theme: 'light' });
    await page.evaluate(() => window.__api.reset());
    await page.evaluate((md) => window.__api.bgPopup(md), '## 任务书\n\n- 派发 **brief**');
    const task = await page.evaluate(() => {
      const el = document.querySelector('.bgagent-strip-tasktext');
      if (!el) return { missing: true, bodyCls: document.body.className };
      return {
        missing: false,
        cls: el.className,
        hidden: el.hidden,
        h2: el.querySelector('h2')?.textContent || '',
        strong: Array.from(el.querySelectorAll('strong')).map(e => e.textContent),
        li: Array.from(el.querySelectorAll('li')).map(e => e.textContent),
        raw: el.textContent || '',
        whiteSpace: getComputedStyle(el).whiteSpace,
      };
    });
    check(!task.missing && task.h2 === '任务书' && task.strong.includes('brief') && task.li.includes('派发 brief') && !task.raw.includes('## 任务书') && task.whiteSpace === 'normal',
      'bgAgentPopup mobile strip task brief renders markdown', task);
    await context.close();
  }

  check(errors.length === 0, 'no pageerror across surfaces', errors);
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
console.log(`md-render-surfaces: ${passes} PASS, ${failures} FAIL${CAPTURE_ONLY ? ' (capture-only)' : ''}`);
if (failures && !CAPTURE_ONLY) process.exitCode = 1;
