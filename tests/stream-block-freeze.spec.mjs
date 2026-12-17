// stream-block-freeze.spec.mjs — P0 streaming block-level freeze (#5183)
//
// 判据面 = 真实前端模块 + 真实 vendored marked 渲染出的 DOM / 计数器读数。
// 覆盖：
//   F1 复杂 Markdown 最终帧与一次性全量渲染逐字节一致（含跨空行列表/引用/表格/
//      围栏/公式/uicard/mermaid、引用式链接定义、缩进代码、未闭合尾围栏）；
//      流式期图围栏仍按代码块渲染（不做图占位）。
//   F2 只重解析尾部：计数器读数证明每帧 parsedChars 远小于整段长度、已闭合块
//      冻结复用；跨空行结构与引用定义不再逼回整段重渲（旧实现的反例场景）。
//   F3 流式过程不丢块/不重复/不闪烁：逐帧标记恰好一次、文本单调增长、首个已闭合
//      块 DOM 节点跨帧存活（append-only，不重建）。
//   F4 ask / agent 两条流式入口同样消费分块结果，定稿帧与全量渲染一致。
//   F5 缓存失效：段标识变更（round/block）与渲染环境变更（locale）触发重建且
//      最终帧仍与全量渲染一致。

import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/stream-block-freeze/harness.html';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

let server;
let baseUrl;

test.beforeAll(async () => {
  const root = fs.realpathSync(REPO_ROOT);
  server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    const filePath = path.resolve(root, `.${pathname}`);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function newPage(browser) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 900, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${baseUrl}${HARNESS_PATH}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  expect(await page.evaluate(() => window.__markedLoaded), 'the real vendored marked loaded').toBe(true);
  return { context, page, pageErrors };
}

function chunkText(text, n) {
  const size = Math.ceil(text.length / n);
  const parts = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

const TRICKY_TEXT = [
  '# 标题 MK01',
  '',
  '段落一 `inline code` 与 **加粗**，标记 MK02。',
  '',
  '- 列表项 A MK03',
  '- 列表项 B MK04',
  '',
  '- 松散列表项 C MK05',
  '',
  '  - 嵌套项 MK06',
  '',
  '> 引用第一段 MK07',
  '>',
  '> 引用第二段 MK08',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| 单元格 MK09 | 42 |',
  '',
  '```js',
  'const a = 1;',
  '',
  'const b = "MK10";',
  '```',
  '',
  '```uicard',
  '{"type":"kv","title":"卡片","items":[{"k":"键","v":"值 MK11"}]}',
  '```',
  '',
  '```mermaid',
  'graph TD',
  'A-->B',
  '```',
  '',
  '$$',
  'a + b',
  '',
  '= c',
  '$$',
  '',
  '[ref]: https://example.com/ref',
  '',
  '跨块引用链接：[点这里][ref] MK12',
  '',
  '    indented code MK13',
  '    second line',
  '',
  '结尾段落 MK14。',
].join('\n');

const TRAILING_OPEN_FENCE_TEXT = [
  '第一段 MK20',
  '',
  '第二段 MK21',
  '',
  '第三段 MK22',
  '',
  '第四段 MK23',
  '',
  '```js',
  'const a = 1;',
  '',
  'const b = "MK24";',
].join('\n');

/** Long mixed reply: 30+ top-level blocks, including constructs that defeated
 *  the old conservative splitter (link ref definition, loose list, table,
 *  closed fences). */
function buildLongReply() {
  const blocks = [];
  const markers = [];
  blocks.push('[ref]: https://example.com/long-ref');
  const para = (id) => {
    const m = `MK${String(id).padStart(2, '0')}`;
    markers.push(m);
    blocks.push(`长回复段落 ${id}：标记 ${m}，用于验证块级冻结只重解析尾部。`);
  };
  para(1);
  para(2);
  markers.push('MKL01', 'MKL02');
  blocks.push(`- 松散列表第一项 MKL01\n\n- 松散列表第二项 MKL02`);
  markers.push('MKQ01', 'MKQ02');
  blocks.push(`> 引用上半段 MKQ01\n>\n> 引用下半段 MKQ02`);
  markers.push('MKT01', 'MKT02');
  blocks.push(`| 名称 | 数值 |\n| --- | --- |\n| MKT01 | 1 |\n| MKT02 | 2 |`);
  markers.push('MKC01');
  blocks.push('```js\nconst partA = 1;\n\nconst partB = "MKC01";\n```');
  blocks.push('```uicard\n{"type":"kv","items":[{"k":"状态","v":"冻结"}]}\n```');
  blocks.push('```mermaid\ngraph TD\nA-->B\n```');
  blocks.push('$$\nx + y\n\n= z\n$$');
  for (let id = 3; id <= 14; id++) para(id);
  markers.push('MKQ03');
  blocks.push(`> 尾部引用 MKQ03`);
  markers.push('MKT03');
  blocks.push(`| 列 | 值 |\n| --- | --- |\n| MKT03 | 3 |`);
  for (let id = 15; id <= 22; id++) para(id);
  return { text: blocks.join('\n\n'), blocks, markers };
}

test.describe('F1 — 复杂 Markdown 最终帧等价', () => {
  test('streamed terminal DOM is byte-identical to a one-shot full render (cross-blank constructs)', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const parts = chunkText(TRICKY_TEXT, 28);
    await page.evaluate((p) => window.__streamParts(p, []), parts);
    const mid = await page.evaluate(() => window.__readBubble());
    await page.evaluate(() => window.__finishAi());
    const term = await page.evaluate(() => window.__readBubble());
    const ref = await page.evaluate((t) => window.__fullRender(t), TRICKY_TEXT);
    expect(pageErrors).toEqual([]);
    // Non-vacuous reference: real blocks rendered.
    expect(ref).toContain('<h1');
    expect(ref).toContain('<table');
    expect(ref).toContain('<pre>');
    expect(ref).toContain('nf-uicard');
    expect(ref).toContain('nf-mermaid');
    expect(ref).toContain('nf-math');
    expect(term, 'terminal bubble exists').not.toBeNull();
    expect(term.innerHTML, 'final DOM equals the full one-shot render byte-for-byte').toBe(ref);
    // Streaming gate: diagrams stay code during streaming, appear at final only.
    expect(mid.innerHTML).not.toContain('nf-mermaid');
    expect(mid.innerHTML).toContain('language-mermaid');
    expect(mid.text).toContain('MK12');
    await context.close();
  });

  test('a message ending inside an unclosed fence still matches the one-shot render; the open fence is never frozen', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const parts = chunkText(TRAILING_OPEN_FENCE_TEXT, 18);
    const { stats, records } = await page.evaluate((p) => window.__streamParts(p, []), parts);
    await page.evaluate(() => window.__finishAi());
    const term = await page.evaluate(() => window.__readBubble());
    const ref = await page.evaluate((t) => window.__fullRender(t), TRAILING_OPEN_FENCE_TEXT);
    expect(pageErrors).toEqual([]);
    expect(term.innerHTML, 'final DOM equals the one-shot render').toBe(ref);
    // The open trailing fence stays in the tail; only the closed paragraphs freeze.
    expect(stats.frozenBlocks, 'closed leading blocks froze').toBeGreaterThanOrEqual(2);
    expect(stats.frozenBlocks, 'the unclosed fence block was NOT frozen').toBeLessThanOrEqual(3);
    const lastFrame = records[records.length - 1];
    expect(lastFrame.textLen).toBeGreaterThan(0);
    expect(lastFrame.htmlLen).toBeGreaterThan(0);
    await context.close();
  });

  test('thinking stream freezes blocks and its final frame matches the one-shot render', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const parts = chunkText(TRICKY_TEXT, 24);
    const stats = await page.evaluate((p) => window.__streamThinking(p), parts);
    await page.evaluate(() => window.__finishThinking());
    const term = await page.evaluate(() => window.__readThinking());
    const ref = await page.evaluate((t) => window.__fullRenderThinking(t), TRICKY_TEXT);
    expect(pageErrors).toEqual([]);
    expect(term, 'thinking terminal content exists').not.toBeNull();
    expect(stats.frozenBlocks, 'thinking leg froze closed blocks').toBeGreaterThanOrEqual(4);
    expect(stats.maxParsedCharsPerFrame).toBeLessThan(TRICKY_TEXT.length * 0.5);
    expect(term, 'thinking terminal DOM equals the one-shot render (parseVoice=false)').toBe(ref);
    await context.close();
  });
});

test.describe('F2/F3 — 只重解析尾部 + 流式过程稳定', () => {
  test('long mixed reply freezes blocks and re-parses only the bounded tail each frame', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const { text, blocks, markers } = buildLongReply();
    const parts = blocks.map((b, i) => ({
      text: i < blocks.length - 1 ? `${b}\n\n` : b,
      expect: markers.filter((m) => b.includes(m)),
    }));
    // Sanity: the streamed parts concatenate back to the exact source.
    expect(parts.map((p) => p.text).join('')).toBe(text);
    const { records, stats } = await page.evaluate(
      ({ p, m }) => window.__streamParts(p, m),
      { p: parts, m: markers },
    );
    await page.evaluate(() => window.__finishAi());
    const term = await page.evaluate(() => window.__readBubble());
    const ref = await page.evaluate((t) => window.__fullRender(t), text);
    expect(pageErrors).toEqual([]);
    expect(term.innerHTML, 'final DOM equals the one-shot render').toBe(ref);

    // Counter assertions: block-level freeze actually engaged.
    expect(stats.frames, 'stream rendered multiple frames').toBeGreaterThan(15);
    expect(stats.frozenBlocks, 'closed blocks were frozen for reuse').toBeGreaterThanOrEqual(blocks.length - 3);
    expect(stats.maxParseCallsPerFrame, 'only tail (+ newly closed block) parsed per frame')
      .toBeLessThanOrEqual(4);
    expect(stats.maxParsedCharsPerFrame, 'per-frame parsed source stays bounded (not the whole reply)')
      .toBeLessThan(text.length * 0.35);
    const avgParsed = stats.parsedChars / stats.frames;
    expect(avgParsed, 'average parsed chars per frame is a fraction of full length')
      .toBeLessThan(text.length * 0.25);
    expect(stats.parseCalls, 'total parse calls scale with blocks, not frames × blocks')
      .toBeLessThan(blocks.length + stats.frames * 2);

    // No lost / duplicated / reordered blocks across frames.
    for (const rec of records) {
      expect(rec.missing, 'every delivered marker is rendered in that frame').toEqual([]);
      expect(rec.duplicates, 'no marker ever appears twice').toEqual([]);
      expect(rec.htmlLen).toBeGreaterThan(0);
    }
    const countsByMarker = markers.map((_, i) => records.map((r) => r.counts[i]));
    for (const seq of countsByMarker) {
      for (let i = 1; i < seq.length; i++) {
        expect(seq[i], 'marker presence is monotone (never lost once shown)').toBeGreaterThanOrEqual(seq[i - 1]);
      }
    }
    for (let i = 1; i < records.length; i++) {
      expect(records[i].textLen, 'rendered text only grows').toBeGreaterThanOrEqual(records[i - 1].textLen);
    }
    // Frozen DOM nodes persist across frames (append-only, no rebuild/flicker).
    const last = records[records.length - 1];
    expect(last.firstStable, 'the first frozen DOM node survived across subsequent frames')
      .toBeGreaterThan(records.length * 0.6);
    await context.close();
  });
});

test.describe('F4 — ask / agent 流式入口消费分块结果', () => {
  const long = buildLongReply();
  const SHORT_BLOCKS = long.blocks.slice(0, 18);
  const SHORT_TEXT = SHORT_BLOCKS.join('\n\n');
  const shortParts = SHORT_BLOCKS.map((b, i) => (i < SHORT_BLOCKS.length - 1 ? `${b}\n\n` : b));

  test('ask answer streams block-incrementally and finalizes to the full render', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const { stats } = await page.evaluate((p) => window.__streamAsk(p), shortParts);
    await page.evaluate(() => window.__finishAsk());
    const finalHtml = await page.evaluate(() => window.__readAsk());
    const ref = await page.evaluate((t) => window.__fullRender(t), SHORT_TEXT);
    expect(pageErrors).toEqual([]);
    expect(stats.frames).toBeGreaterThanOrEqual(SHORT_BLOCKS.length - 1);
    expect(stats.frozenBlocks, 'ask leg froze closed blocks').toBeGreaterThanOrEqual(SHORT_BLOCKS.length - 3);
    expect(stats.maxParseCallsPerFrame, 'ask leg parses at most tail + one newly closed block')
      .toBeLessThanOrEqual(4);
    expect(stats.maxParsedCharsPerFrame).toBeLessThan(SHORT_TEXT.length * 0.4);
    expect(finalHtml, 'ask terminal content equals the one-shot render').toBe(ref);
    await context.close();
  });

  test('agent text streams block-incrementally and finalizes to the full render', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const { stats } = await page.evaluate((p) => window.__streamAgent(p), shortParts);
    await page.evaluate(() => window.__finishAgent());
    const finalHtml = await page.evaluate(() => window.__readAgent());
    const ref = await page.evaluate((t) => window.__fullRender(t), SHORT_TEXT);
    expect(pageErrors).toEqual([]);
    expect(stats.frames).toBeGreaterThanOrEqual(SHORT_BLOCKS.length - 1);
    expect(stats.frozenBlocks, 'agent leg froze closed blocks').toBeGreaterThanOrEqual(SHORT_BLOCKS.length - 3);
    expect(stats.maxParseCallsPerFrame, 'agent leg parses at most tail + one newly closed block')
      .toBeLessThanOrEqual(4);
    expect(stats.maxParsedCharsPerFrame).toBeLessThan(SHORT_TEXT.length * 0.4);
    expect(finalHtml, 'agent terminal bubble equals the one-shot render').toBe(ref);
    await context.close();
  });
});

test.describe('F5 — 缓存失效（段标识 / 渲染环境）', () => {
  test('a non-continuing segment mark resets the frozen cache and finalizes correctly', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const items = [
      { text: '段一\n\n', mark: { round: 1, block: 1 } },
      { text: '段二\n\n', mark: { round: 1, block: 2 } },
      { text: '段三\n\n', mark: { round: 1, block: 3 } },
      { text: '段四\n\n', mark: { round: 1, block: 4 } },
      { text: '段五', mark: { round: 2, block: 1 } },
    ];
    const { stats } = await page.evaluate((it) => window.__streamMarked(it), items);
    await page.evaluate(() => window.__finishAi());
    const term = await page.evaluate(() => window.__readBubble());
    const fullText = items.map((i) => i.text).join('');
    const ref = await page.evaluate((t) => window.__fullRender(t), fullText);
    expect(pageErrors).toEqual([]);
    expect(stats.resets, 'segment boundary reset the block cache').toBeGreaterThanOrEqual(1);
    expect(term.innerHTML).toBe(ref);
    await context.close();
  });

  test('locale switch mid-stream invalidates frozen block HTML and finalizes correctly', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const long = buildLongReply();
    const preBlocks = long.blocks.slice(0, 8);
    const result = await page.evaluate(async (blocks) => {
      const chatMod = await import('/src/main/resources/web/js/chat.js');
      const i18n = await import('/src/main/resources/web/js/i18n.js');
      const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const stats = chatMod.enableStreamBlockStats();
      chatMod.renderUserBubble('把结论写给我', [], Date.now());
      for (let i = 0; i < blocks.length; i++) {
        chatMod.appendAiText(`${blocks[i]}\n\n`, { round: 1, block: i + 1 });
        await raf2();
      }
      const frozenBefore = stats.frozenBlocks;
      i18n.setLocale('en');
      chatMod.appendAiText('post-locale 段落', { round: 1, block: blocks.length + 1 });
      await raf2();
      const finalStats = chatMod.disableStreamBlockStats();
      return { frozenBefore, finalStats };
    }, preBlocks);
    await page.evaluate(() => window.__finishAi());
    const term = await page.evaluate(() => window.__readBubble());
    const fullText = `${preBlocks.map((b) => `${b}\n\n`).join('')}post-locale 段落`;
    const ref = await page.evaluate((t) => window.__fullRender(t), fullText);
    expect(pageErrors).toEqual([]);
    expect(result.frozenBefore, 'blocks were frozen before the locale switch').toBeGreaterThanOrEqual(2);
    // The environment fingerprint changed ⇒ the next frame rebuilt from offset 0.
    expect(result.finalStats.resets, 'locale switch reset the block cache').toBeGreaterThanOrEqual(1);
    expect(result.finalStats.frames).toBeGreaterThan(8);
    expect(term.innerHTML).toBe(ref);
    await page.evaluate(() => window.__setLocale('zh-CN'));
    await context.close();
  });
});
