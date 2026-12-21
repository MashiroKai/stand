// ask-report-face.test.mjs — 旧 `<report>` 块「显示层兼容」契约测（2026-12-16 作者裁定）
//
// 背景：启动期 ReportBlockMigration 在 50GB 数据根上启动扫描超时（2026-12-16 两次换包
// 失败根因）。作者裁定：不再迁移/改写历史数据；旧历史消息里的 `<report>…</report>`
// 块改由**显示层**动态处理——旧数据（带 report 块）显示时被剥（只显块内正文），
// 新数据/无 report 块内容照常显示，历史文件一字节不动。
//
// 收敛面（AF-1..AF-7）：
//   AF-1 utils.js 携带显示层 report 辅助（extractOutputInner / reportFaceText /
//        _outputTagsBalancedOn / RE_OUTPUT_PAIR）。
//   AF-2 askDialog.js 唯一 HTML 落点 setMarkdownHtml 经 reportFaceText 收口。
//   AF-3 成对块：extractOutputInner / reportFaceText 取块内正文（框外叙述不显示）。
//   AF-4 无 report 块：reportFaceText 原文返回（不吞历史消息）。
//   AF-5 散标签/截断旧消息：reportFaceText 去掉围栏外标签记号保留正文；流式中间态
//        （未配平）不吐裸标签；围栏内字面标签是内容不是结构。
//   AF-6 renderMarkdownWithMath 管线：成对块 → `<div class="nf-output">` 嵌套渲染块内
//        markdown、输出无裸 `<report>`；散标签转义为字面文本；无块文本照常渲染。
//
// 载体：node 直跑——被测代码从真实源文件读取（不抄副本）；utils.js 依赖按
// bad-msg-token-fallback.test.mjs 同款 data:URL 桩替换。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const utilsSrc = readFileSync('src/main/resources/web/js/utils.js', 'utf8');
const askSrc = readFileSync('src/main/resources/web/js/askDialog.js', 'utf8');

async function loadUtils() {
  if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
  if (typeof globalThis.document === 'undefined') {
    const fakeEl = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {}, insertBefore() {} });
    globalThis.document = { createElement: fakeEl, createTextNode: () => ({}), addEventListener() {} };
  }
  const vendor = new URL('../../src/main/resources/web/vendor/marked.min.js', import.meta.url);
  const mod = { exports: {} };
  vm.runInThisContext(new Function('module', 'exports', await readFile(vendor, 'utf8'))
    .call(mod.exports, mod, mod.exports));
  globalThis.marked = mod.exports.marked || mod.exports;
  const file = new URL('../../src/main/resources/web/js/utils.js', import.meta.url);
  const source = await readFile(file, 'utf8');
  const stubs = [
    'const sanitizeMarkdownHtml = (h) => h;',
    'const markTrustedMath = (x) => x;',
    'const renderUiCard = () => null;',
    'const transformLinksAndPaths = (h) => h;',
    "const classifyImageLink = () => null; const renderImageLinkMarkup = () => '';\n    const renderImageTokenMarkup = () => null;",
    'const installMdLinkImageFallback = () => {}; const installRemoteMdImageFallback = () => {};',
    'const state = { getActiveView: () => null };',
    'const copyToClipboard = async () => {}; const copyRichToClipboard = async () => {};',
    "const t = (k) => k; const getLocale = () => 'zh-CN';",
    'const appendDeviceRouteQuery = (u) => u;',
    "const currentSelfDeviceName = () => '';",
    'const voiceEnabled = () => false; const chatMarkdownImagesEnabled = () => false;',
    'const createScrollPill = () => null;',
    'const countUnread = () => 0;',
    'const jumpToRow = () => {}; const flashArrival = () => {}; const PRUNE_STEP_PX = 0;' +
      ' const areRowsCompletelyVisible = () => false; const getEffectiveVisibleRect = () => null;',
  ].join('\n');
  const stripped = source.replace(/^import [^;]+ from '\.\/[^']+';.*$/gm, '');
  return import('data:text/javascript,' + encodeURIComponent(stubs + '\n' + stripped));
}

test('AF-1 utils.js carries the display-time legacy report helpers', () => {
  assert.ok(/RE_OUTPUT_PAIR/.test(utilsSrc), 'RE_OUTPUT_PAIR must live in utils.js');
  assert.ok(/export function extractOutputInner/.test(utilsSrc), 'extractOutputInner must be exported');
  assert.ok(/export function reportFaceText/.test(utilsSrc), 'reportFaceText must be exported');
  assert.ok(/_outputTagsBalancedOn/.test(utilsSrc), '_outputTagsBalancedOn must live in utils.js');
});

test('AF-2 askDialog.js setMarkdownHtml goes through reportFaceText', () => {
  const at = askSrc.indexOf('function setMarkdownHtml');
  assert.ok(at >= 0, 'setMarkdownHtml not found');
  const body = askSrc.slice(at, askSrc.indexOf('\n}', at) + 2);
  assert.ok(/reportFaceText\s*\(\s*text/.test(body), 'setMarkdownHtml must normalize through reportFaceText');
  assert.ok(/import \{[^}]*reportFaceText[^}]*\} from '\.\/utils\.js'/.test(askSrc), 'askDialog must import reportFaceText');
});

test('AF-3 balanced report block displays only the block inner (legacy data)', async () => {
  const { extractOutputInner, hasOutputBlock, reportFaceText } = await loadUtils();
  const raw = '过程叙述 **不该出现**\n<report>\n最终结论 **加粗**\n</report>\n尾部叙述';
  assert.equal(extractOutputInner(raw), '最终结论 **加粗**');
  assert.equal(hasOutputBlock(raw), true);
  assert.equal(reportFaceText(raw), '最终结论 **加粗**');
  // 多个成对块：块内正文按出现序拼起来
  assert.equal(reportFaceText('<report>甲</report>外<report>乙</report>'), '甲\n\n乙');
});

test('AF-4 content without report blocks renders unchanged', async () => {
  const { extractOutputInner, hasOutputBlock, reportFaceText } = await loadUtils();
  const plain = '普通回复 **没有块** [链接](https://a.com)';
  assert.equal(extractOutputInner(plain), null);
  assert.equal(hasOutputBlock(plain), false);
  assert.equal(reportFaceText(plain), plain);
});

test('AF-5 stray/unbalanced tags are stripped; streaming hides half tags; fences stay literal', async () => {
  const { reportFaceText, extractOutputInner } = await loadUtils();
  // 截断旧消息（未配平）：去掉标签记号，正文保留
  assert.equal(reportFaceText('前后 <report> 正文'), '前后  正文');
  assert.equal(reportFaceText('正文 </report> 后'), '正文  后');
  // 流式中间态：出现标签但未配平 ⇒ 先不吐裸标签
  assert.equal(reportFaceText('半截 <report> 内容', true), '');
  assert.equal(reportFaceText('<report>完整</report>', true), '完整');
  assert.equal(reportFaceText('无块的流', true), '无块的流');
  // 围栏内字面标签是内容不是结构
  const fenced = '说明\n```\n<report>代码里的字面</report>\n```';
  assert.equal(extractOutputInner(fenced), null);
  assert.equal(reportFaceText(fenced), fenced);
});

test('AF-6 markdown pipeline renders block inner and never leaks report tags', async () => {
  const { renderMarkdownWithMath } = await loadUtils();
  const html = renderMarkdownWithMath('框外叙述<report>块内 **加粗**</report>', true, { cache: false });
  assert.ok(!html.includes('<report>') && !html.includes('&lt;report&gt;'), 'balanced tags must be invisible');
  assert.match(html, /nf-output/);
  assert.match(html, /<strong>加粗<\/strong>/);
  // 无块文本照常渲染
  const plain = renderMarkdownWithMath('没有块 **加粗**', true, { cache: false });
  assert.ok(!plain.includes('nf-output'));
  assert.match(plain, /<strong>加粗<\/strong>/);
  // 散标签不吞后段：转义成字面文本
  const stray = renderMarkdownWithMath('前 <report> **后段**', true, { cache: false });
  assert.ok(!stray.includes('<report>'));
  assert.ok(stray.includes('&lt;report&gt;'));
  assert.match(stray, /<strong>后段<\/strong>/);
});
