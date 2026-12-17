// code-toolbar-diff.spec.mjs — P1-A (#5182) UI spec: always-visible code
// toolbar, unified diff/patch fence rendering, hljs language additions, mobile
// no-overflow layout, and streaming block-freeze compatibility.
//
// Fixture = the real stream-block-freeze harness (real vendored marked +
// vendored highlight.min.js + real frontend modules, no stubs).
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

async function newPage(browser, opts = {}) {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: opts.viewport || { width: 900, height: 1200 },
    colorScheme: opts.colorScheme || 'light',
    hasTouch: !!opts.hasTouch,
    deviceScaleFactor: opts.dpr || 1,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${baseUrl}${HARNESS_PATH}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  expect(await page.evaluate(() => typeof window.hljs !== 'undefined'), 'vendored hljs loaded').toBe(true);
  return { context, page, pageErrors };
}

async function renderInto(page, md) {
  await page.evaluate(async (md) => {
    const u = await import('/src/main/resources/web/js/utils.js');
    const host = document.getElementById('chat');
    host.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'row ai';
    const bubble = document.createElement('div');
    bubble.className = 'bubble ai';
    bubble.innerHTML = u.renderMarkdownWithMath(md, true);
    row.appendChild(bubble);
    host.appendChild(row);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, md);
}

const SCALA_SRC = 'object Main {\n  def main(args: Array[String]): Unit =\n    println("hi")\n}';
const DART_SRC = 'void main() {\n  var x = 1;\n  print(x);\n}';
const SWIFT_SRC = 'let x = 1\nprint("hi")';
const KOTLIN_SRC = 'fun main() {\n  println("hi")\n}';
const TOML_SRC = '[server]\nport = 8080';
const UNKNOWN_SRC = 'alpha < beta\nline two';
const BARE_SRC = 'plain fence\nsecond line';
const RAW_PRE = 'raw pre line\nline2';
const DIFF_SRC = ['--- a/utils.js', '+++ b/utils.js', '@@ -1,3 +1,3 @@', '-const a = 1;', '+const a = 2;', ' same();'].join('\n');
const PATCH_SRC = ['--- /dev/null', '+++ b/new.js', '@@ -0,0 +1,2 @@', '+function hi() {', '+}'].join('\n');
const OVERLONG = `const overlong = "${'a'.repeat(20010)}";`;

function fullDoc() {
  return [
    '# P1-A 代码块工具条与 diff 围栏',
    '',
    '```scala', SCALA_SRC, '```',
    '',
    '```dart', DART_SRC, '```',
    '',
    '```swift', SWIFT_SRC, '```',
    '',
    '```kotlin', KOTLIN_SRC, '```',
    '',
    '```toml', TOML_SRC, '```',
    '',
    '```unknownlang', UNKNOWN_SRC, '```',
    '',
    '```', BARE_SRC, '```',
    '',
    `<pre>${RAW_PRE}</pre>`,
    '',
    '```diff', DIFF_SRC, '```',
    '',
    '```patch', PATCH_SRC, '```',
    '',
    '```js', OVERLONG, '```',
    '',
    '```mermaid', 'graph TD; A-->B;', '```',
  ].join('\n');
}

test.describe('P1-A 代码块常显工具条 + diff 围栏统一渲染 + 补语言', () => {
  test('toolbar, hljs languages, diff/patch cards, overlong fallback', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await renderInto(page, fullDoc());

    const v = await page.evaluate(() => {
      const host = document.querySelector('#chat');
      const readWrap = (w) => {
        const toolbar = w.querySelector(':scope > .code-block-toolbar');
        const pre = w.querySelector('pre');
        const code = w.querySelector('pre > code');
        const copy = w.querySelector('.code-copy-btn');
        const langEl = toolbar && toolbar.querySelector('.code-block-lang');
        const copyCs = copy ? getComputedStyle(copy) : null;
        const cr = copy ? copy.getBoundingClientRect() : null;
        return {
          kind: w.dataset.codeKind,
          langAttr: w.dataset.codeLang || '',
          langText: langEl ? langEl.textContent : null,
          langTransform: langEl ? getComputedStyle(langEl).textTransform : null,
          fileText: toolbar && toolbar.querySelector('.code-block-file') ? toolbar.querySelector('.code-block-file').textContent : null,
          noteText: toolbar && toolbar.querySelector('.code-block-note') ? toolbar.querySelector('.code-block-note').textContent : null,
          added: toolbar && toolbar.querySelector('.nf-fc-added') ? toolbar.querySelector('.nf-fc-added').textContent : null,
          removed: toolbar && toolbar.querySelector('.nf-fc-removed') ? toolbar.querySelector('.nf-fc-removed').textContent : null,
          hasToolbar: !!toolbar,
          hasCopy: !!copy,
          copyOpacity: copyCs ? copyCs.opacity : null,
          copyVisible: !!cr && cr.width > 0 && cr.height > 0,
          hasWrapBtn: !!(toolbar && toolbar.querySelector('[data-code-tool="wrap"]')),
          hasLineBtn: !!(toolbar && toolbar.querySelector('[data-code-tool="linenos"]')),
          preText: pre ? pre.textContent : null,
          codeText: code ? code.textContent : null,
          hasPre: !!pre,
          hasHljs: code ? code.classList.contains('hljs') : false,
          tokens: code ? code.querySelectorAll('[class*="hljs-"]').length : 0,
          lineSpans: code ? code.querySelectorAll('.nf-code-line').length : 0,
          overlong: !!(code && code.dataset.codeOverlong === '1'),
          diffRows: w.querySelectorAll('.nf-diff-row').length,
          diffAdd: [...w.querySelectorAll('.nf-diff-add')].map((e) => e.textContent),
          diffDel: [...w.querySelectorAll('.nf-diff-del')].map((e) => e.textContent),
          diffHunk: [...w.querySelectorAll('.nf-diff-hunk')].map((e) => e.textContent),
          diffMeta: [...w.querySelectorAll('.nf-diff-meta')].map((e) => e.textContent),
          diffBody: !!w.querySelector('.nf-diff .nf-diff-body'),
          copyStore: w.dataset.codeCopy || '',
        };
      };
      return {
        wraps: [...host.querySelectorAll('.code-block-wrap')].map(readWrap),
        mermaid: host.querySelectorAll('.nf-mermaid').length,
      };
    });

    expect(pageErrors).toEqual([]);
    expect(v.mermaid).toBe(1);
    expect(v.wraps.length, 'all code/diff fences wrapped (mermaid excluded)').toBe(11);

    const byLang = (l) => v.wraps.find((w) => w.langAttr === l && w.kind === 'code');
    const scala = byLang('scala');
    const dart = byLang('dart');
    const swift = byLang('swift');
    const kotlin = byLang('kotlin');
    const toml = byLang('toml');
    const unknown = byLang('unknownlang');
    const bare = v.wraps.find((w) => w.langAttr === '' && w.codeText === `${BARE_SRC}\n`);
    const rawPre = v.wraps.find((w) => w.kind === 'pre');
    const diff = v.wraps.find((w) => w.kind === 'diff' && w.langAttr === 'diff');
    const patch = v.wraps.find((w) => w.kind === 'diff' && w.langAttr === 'patch');
    const overlong = v.wraps.find((w) => w.overlong);

    // Every code/diff block: toolbar present, copy always visible (no hover needed).
    for (const w of v.wraps) {
      expect(w.hasToolbar, `toolbar for ${w.kind}/${w.langAttr}`).toBe(true);
      expect(w.hasCopy, `copy button for ${w.kind}/${w.langAttr}`).toBe(true);
      expect(w.copyOpacity, `copy always visible for ${w.kind}/${w.langAttr}`).toBe('1');
      expect(w.copyVisible, `copy has box for ${w.kind}/${w.langAttr}`).toBe(true);
    }

    // Known languages: P1-A additions highlight with a language label + line spans.
    for (const [name, w, src] of [['scala', scala, SCALA_SRC], ['dart', dart, DART_SRC], ['swift', swift, SWIFT_SRC], ['kotlin', kotlin, KOTLIN_SRC], ['toml', toml, TOML_SRC]]) {
      expect(w, `${name} block exists`).toBeTruthy();
      expect(w.hasHljs, `${name} highlighted`).toBe(true);
      expect(w.tokens, `${name} has hljs token spans`).toBeGreaterThan(0);
      expect(w.langText).toBe(name);
      expect(w.langTransform).toBe('uppercase');
      expect(w.hasWrapBtn).toBe(true);
      expect(w.hasLineBtn).toBe(true);
      expect(w.codeText).toBe(`${src}\n`);
      expect(w.lineSpans).toBe(src.split('\n').length);
    }

    // Unknown / bare / raw <pre>: plain-text label, no hljs, text preserved.
    expect(unknown.hasHljs).toBe(false);
    expect(unknown.tokens).toBe(0);
    expect(unknown.langText).toBe('unknownlang');
    expect(unknown.codeText).toBe(`${UNKNOWN_SRC}\n`);
    expect(bare.langText).toBe('纯文本');
    expect(bare.hasHljs).toBe(false);
    expect(bare.codeText).toBe(`${BARE_SRC}\n`);
    expect(rawPre.langText).toBe('纯文本');
    expect(rawPre.hasWrapBtn).toBe(true);
    expect(rawPre.hasLineBtn).toBe(false);
    expect(rawPre.preText).toBe(RAW_PRE);

    // Overlong known language: not highlighted, note shown, source preserved.
    expect(overlong).toBeTruthy();
    expect(overlong.hasHljs).toBe(false);
    expect(overlong.tokens).toBe(0);
    expect(overlong.noteText).toBe('未着色（超长）');
    expect(overlong.codeText).toBe(`${OVERLONG}\n`);

    // diff fence → shared diff card (same row classes, file label, +/− stats, copy only).
    expect(diff.kind).toBe('diff');
    expect(diff.langText).toBe('diff');
    expect(diff.fileText).toBe('· utils.js');
    expect(diff.added).toBe('+1');
    expect(diff.removed).toBe('−1');
    expect(diff.hasPre).toBe(false);
    expect(diff.hasWrapBtn).toBe(false);
    expect(diff.hasLineBtn).toBe(false);
    expect(diff.diffBody).toBe(true);
    expect(diff.diffRows).toBe(6);
    expect(diff.diffAdd).toEqual(['+const a = 2;']);
    expect(diff.diffDel).toEqual(['-const a = 1;']);
    expect(diff.diffHunk).toEqual(['@@ -1,3 +1,3 @@']);
    expect(diff.diffMeta).toEqual(['--- a/utils.js', '+++ b/utils.js']);
    expect(diff.copyStore).toBe(`${DIFF_SRC}\n`);

    // patch fence → same card surface, /dev/null header yields the new file name.
    expect(patch.kind).toBe('diff');
    expect(patch.langText).toBe('patch');
    expect(patch.fileText).toBe('· new.js');
    expect(patch.added).toBe('+2');
    expect(patch.removed).toBe('−0');
    expect(patch.diffRows).toBe(5);
    expect(patch.diffAdd).toEqual(['+function hi() {', '+}']);

    // Wrap / line-number toggles: class flip only; copy stays exact; no DOM rebuild.
    const toggle = await page.evaluate(() => {
      const host = document.querySelector('#chat');
      const wrap = [...host.querySelectorAll('.code-block-wrap')].find((w) => w.dataset.codeLang === 'scala' && w.dataset.codeKind === 'code');
      const code = wrap.querySelector('pre > code');
      const wrapBtn = wrap.querySelector('[data-code-tool="wrap"]');
      const lineBtn = wrap.querySelector('[data-code-tool="linenos"]');
      const copyBtn = wrap.querySelector('.code-copy-btn');
      const before = code.textContent;
      wrapBtn.click();
      const afterWrap = {
        cls: wrap.classList.contains('nf-code-wrap'),
        pressed: wrapBtn.getAttribute('aria-pressed'),
        whiteSpace: getComputedStyle(code).whiteSpace,
      };
      lineBtn.click();
      const afterLine = {
        cls: wrap.classList.contains('nf-code-linenos'),
        pressed: lineBtn.getAttribute('aria-pressed'),
        before: getComputedStyle(code.querySelector('.nf-code-line'), '::before').content,
      };
      const copiedText = code.textContent;
      wrapBtn.click();
      lineBtn.click();
      const afterOff = {
        wrapCls: wrap.classList.contains('nf-code-wrap'),
        lineCls: wrap.classList.contains('nf-code-linenos'),
        wrapPressed: wrapBtn.getAttribute('aria-pressed'),
        linePressed: lineBtn.getAttribute('aria-pressed'),
      };
      return { before, afterWrap, afterLine, copiedText, afterOff, sameCopyBtn: !!copyBtn };
    });
    expect(toggle.sameCopyBtn).toBe(true);
    expect(toggle.afterWrap).toEqual({ cls: true, pressed: 'true', whiteSpace: 'pre-wrap' });
    expect(toggle.afterLine.cls).toBe(true);
    expect(toggle.afterLine.pressed).toBe('true');
    expect(toggle.afterLine.before).not.toBe('none');
    expect(toggle.afterLine.before).not.toBe('normal');
    expect(toggle.copiedText).toBe(toggle.before);
    expect(toggle.afterOff).toEqual({ wrapCls: false, lineCls: false, wrapPressed: 'false', linePressed: 'false' });

    // Copy: code block copies exact source (with trailing newline, no line numbers);
    // diff card copies exact diff source from data-code-copy.
    const copied = await page.evaluate(async () => {
      window.__clip = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (t) => { window.__clip.push(t); } },
      });
      const host = document.querySelector('#chat');
      const scalaWrap = [...host.querySelectorAll('.code-block-wrap')].find((w) => w.dataset.codeLang === 'scala' && w.dataset.codeKind === 'code');
      const diffWrap = host.querySelector('.code-block-wrap[data-code-kind="diff"]');
      scalaWrap.querySelector('.code-copy-btn').click();
      diffWrap.querySelector('.code-copy-btn').click();
      await new Promise((r) => setTimeout(r, 50));
      return window.__clip;
    });
    expect(copied).toEqual([`${SCALA_SRC}\n`, `${DIFF_SRC}\n`]);
    await context.close();
  });

  test('mobile 390x844: toolbar/code/diff never overflow or truncate', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser, {
      viewport: { width: 390, height: 844 }, hasTouch: true, dpr: 2,
    });
    const longLine = `const longLine = "${'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(6)}";`;
    const md = [
      '# 手机窄屏',
      '',
      '```javascript', longLine, '```',
      '',
      '```verylonglanguagenameexample', longLine, '```',
      '',
      '```diff',
      '--- a/very/long/path/to/some/module/that/keeps/going/utils.js',
      '+++ b/very/long/path/to/some/module/that/keeps/going/utils.js',
      '@@ -1,2 +1,2 @@',
      '-const aVeryLongVariableName = "old";',
      '+const aVeryLongVariableName = "new";',
      '```',
    ].join('\n');
    await renderInto(page, md);

    const layout = await page.evaluate(() => {
      const vw = window.innerWidth;
      const host = document.querySelector('#chat');
      const wraps = [...host.querySelectorAll('.code-block-wrap')].map((w) => {
        const toolbar = w.querySelector(':scope > .code-block-toolbar');
        const langEl = toolbar.querySelector('.code-block-lang');
        const langCs = getComputedStyle(langEl);
        const copy = w.querySelector('.code-copy-btn');
        const copyCs = getComputedStyle(copy);
        const cr = copy.getBoundingClientRect();
        const wr = w.getBoundingClientRect();
        const tr = toolbar.getBoundingClientRect();
        return {
          wrap: { left: wr.left, right: wr.right, width: wr.width },
          toolbar: {
            left: tr.left, right: tr.right,
            scrollWidth: toolbar.scrollWidth, clientWidth: toolbar.clientWidth,
          },
          lang: {
            textOverflow: langCs.textOverflow,
            whiteSpace: langCs.whiteSpace,
            overflowX: langCs.overflowX,
          },
          copy: {
            opacity: copyCs.opacity,
            inView: cr.left >= -1 && cr.right <= vw + 1 && cr.width > 0 && cr.height > 0,
          },
          buttons: [...toolbar.querySelectorAll('.code-tool-btn, .code-copy-btn')].map((b) => {
            const r = b.getBoundingClientRect();
            return { text: b.textContent.trim(), sw: b.scrollWidth, cw: b.clientWidth, left: r.left, right: r.right };
          }),
        };
      });
      return {
        vw,
        docScrollW: document.documentElement.scrollWidth,
        bodyScrollW: document.body.scrollWidth,
        wraps,
      };
    });

    expect(pageErrors).toEqual([]);
    expect(layout.docScrollW).toBeLessThanOrEqual(layout.vw + 1);
    expect(layout.bodyScrollW).toBeLessThanOrEqual(layout.vw + 1);
    expect(layout.wraps.length).toBe(3);
    for (const w of layout.wraps) {
      expect(w.wrap.left).toBeGreaterThanOrEqual(-1);
      expect(w.wrap.right).toBeLessThanOrEqual(layout.vw + 1);
      expect(w.toolbar.left).toBeGreaterThanOrEqual(-1);
      expect(w.toolbar.right).toBeLessThanOrEqual(layout.vw + 1);
      expect(w.toolbar.scrollWidth, 'toolbar wraps instead of overflowing').toBeLessThanOrEqual(w.toolbar.clientWidth + 1);
      expect(w.lang.textOverflow).not.toBe('ellipsis');
      expect(w.lang.whiteSpace).not.toBe('nowrap');
      expect(w.lang.overflowX).not.toBe('hidden');
      expect(w.copy.opacity).toBe('1');
      expect(w.copy.inView).toBe(true);
      for (const b of w.buttons) {
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.right).toBeLessThanOrEqual(layout.vw + 1);
        expect(b.sw, `button not clipped: ${b.text}`).toBeLessThanOrEqual(b.cw + 1);
      }
    }
    await context.close();
  });

  test('streaming block-freeze: frozen code/diff blocks keep toolbar; final frame equals full render', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const p1 = [
      '# Streaming P1-A',
      '',
      '```scala',
      'object Main { def main(arg: String) = println(arg) }',
      '```',
      '',
      '```diff',
      '--- a/utils.js',
      '+++ b/utils.js',
      '@@ -1,2 +1,2 @@',
      '-const a = 1;',
      '+const a = 2;',
      '```',
      '',
      '尾段说明（让 scala 围栏退出尾部重解析窗口，进入冻结集）。',
      '',
      '',
    ].join('\n');
    const p2 = '```js\n';
    const p2b = 'const tail = 1;';
    const full = p1 + p2 + p2b;

    const out = await page.evaluate(async ({ p1, p2, p2b, full }) => {
      await window.__reset();
      const mod = window.__chatMod;
      const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const bubble = () => {
        const rows = [...document.querySelectorAll('#chat .row.ai')]
          .filter((r) => !r.classList.contains('thinking-row') && !r.classList.contains('agent-row'));
        const row = rows[rows.length - 1];
        return row ? row.querySelector('.bubble.ai') : null;
      };
      mod.enableStreamBlockStats();
      mod.renderUserBubble('把结论写给我', [], Date.now());
      mod.appendAiText(p1, { round: 1, block: 1 });
      await raf();
      const b1 = bubble();
      const wraps1 = [...b1.querySelectorAll('.code-block-wrap')];
      const scalaWrap = wraps1.find((w) => w.dataset.codeLang === 'scala' && w.dataset.codeKind === 'code');
      window.__probeWrap = scalaWrap;
      const mid1 = {
        wraps: wraps1.length,
        scalaToolbar: !!(scalaWrap && scalaWrap.querySelector('.code-block-toolbar')),
        scalaHljs: !!(scalaWrap && scalaWrap.querySelector('pre code.hljs')),
        scalaCopyVisible: !!(scalaWrap && getComputedStyle(scalaWrap.querySelector('.code-copy-btn')).opacity === '1'),
        diffCard: !!b1.querySelector('.code-block-wrap[data-code-kind="diff"] .nf-diff'),
        diffRows: [...b1.querySelectorAll('.code-block-wrap[data-code-kind="diff"] .nf-diff-row')].length,
        diffStats: b1.querySelector('.code-block-wrap[data-code-kind="diff"] .nf-fc-added')
          ? b1.querySelector('.code-block-wrap[data-code-kind="diff"] .nf-fc-added').textContent : null,
        diffToolbar: !!b1.querySelector('.code-block-wrap[data-code-kind="diff"] .code-block-toolbar'),
      };
      mod.appendAiText(p2, { round: 1, block: 2 });
      await raf();
      const b2 = bubble();
      const wraps2 = [...b2.querySelectorAll('.code-block-wrap')];
      const sameNode = wraps2[0] === window.__probeWrap;
      mod.appendAiText(p2b, { round: 1, block: 3 });
      await raf();
      const b3 = bubble();
      const tailWrap = [...b3.querySelectorAll('.code-block-wrap')].find((w) => w.dataset.codeLang === 'js');
      const mid2 = {
        wraps: b3.querySelectorAll('.code-block-wrap').length,
        tailToolbar: !!(tailWrap && tailWrap.querySelector('.code-block-toolbar')),
        tailCopy: !!(tailWrap && tailWrap.querySelector('.code-copy-btn')),
        frozenCopy: !!b3.querySelector('.code-block-wrap[data-code-kind="diff"] .code-copy-btn'),
        sameNodeStill: wraps2[0] === b3.querySelector('.code-block-wrap'),
      };
      const stats = mod.disableStreamBlockStats();
      window.__finishAi();
      await raf();
      await raf();
      const finalHtml = window.__readBubble().innerHTML;
      const refHtml = window.__fullRender(full);
      return { mid1, sameNode, mid2, stats, finalHtml, refHtml };
    }, { p1, p2, p2b, full });

    expect(pageErrors).toEqual([]);
    expect(out.mid1.wraps).toBe(2);
    expect(out.mid1.scalaToolbar).toBe(true);
    expect(out.mid1.scalaHljs).toBe(true);
    expect(out.mid1.scalaCopyVisible).toBe(true);
    expect(out.mid1.diffCard).toBe(true);
    expect(out.mid1.diffRows).toBe(5);
    expect(out.mid1.diffStats).toBe('+1');
    expect(out.mid1.diffToolbar).toBe(true);
    expect(out.sameNode, 'frozen scala wrapper DOM node reused across frames').toBe(true);
    expect(out.mid2.wraps).toBe(3);
    expect(out.mid2.tailToolbar).toBe(true);
    expect(out.mid2.tailCopy).toBe(true);
    expect(out.mid2.frozenCopy).toBe(true);
    expect(out.mid2.sameNodeStill).toBe(true);
    expect(out.stats.frozenBlocks).toBeGreaterThanOrEqual(1);
    expect(out.finalHtml, 'final streamed DOM equals one-shot full render byte-for-byte').toBe(out.refHtml);
    await context.close();
  });
});
