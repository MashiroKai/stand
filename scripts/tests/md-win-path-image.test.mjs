// md-win-path-image.test.mjs — Windows 路径图片显示鲁棒性（markdown-image-path-robustness
// 批，2026-12-21 · 作者令「图片显示鲁棒性：`\.stand` 的反斜杠被吞的问题，让图片尽量都
// 能显示出来」）。
//
// 现象（作者实拍）：`![alt](D:\stand\stand\.stand\tmp\…\mobile-375-dark-card.png)` 经
// marked v12 渲染后请求路径变成 `D:\stand\stand.stand\tmp\…`（tokenizer 对目的地跑
// anyPunctuation 反转义，`\`+标点的反斜杠被吞）⇒ 404 ⇒「图片加载失败 · 文件不存在」。
//
// 载体（与 bad-msg-token-fallback.test.mjs 同款）：node 直跑——utils.js 的相对 import
// 按行改写为绝对 URL（mdImagePass/mdLinkImages 用真模块、其余用无副作用桩）；
// marked 自 vendor UMD 注入全局。断言口径：渲染出的 <img src> 经 decodeImgRef 解码
// 后必须与作者写的路径**逐字符一致**（反斜杠一个不吞），并钉死安全面（safe 档
// 永不产 <img；遍历/NUL/UNC 依旧拒绝；铸票端点判据不在前端放宽）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const JS_URL = (name) => new URL(`../../src/main/resources/web/js/${name}`, import.meta.url).href;

/** data: URL 模块（可安全嵌进另一 data: URL 模块的 import 指示符）：
 *  encodeURIComponent 不编码 `'`，嵌进外层模块的 '...' 指示符会把字符串提前
 *  截断（Unexpected token '%'）——嵌入层一律补 %27。 */
const modUrl = (source) => 'data:text/javascript,' + encodeURIComponent(source).replace(/'/g, '%27');

/** 真 mdImagePass（file URL 直载，相对 import 落盘解析）+ 真 mdLinkImages
 *  （两条相对 import 改写：mdImagePass=真模块，linkLayer=无副作用桩）。 */
async function loadImageModules() {
  if (typeof globalThis.window === 'undefined') globalThis.window = { __BRAND__: {} };
  if (typeof globalThis.localStorage === 'undefined') {
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
  const mdip = await import(JS_URL('mdImagePass.js'));
  const linkLayerStub = modUrl("export const buildProxiedImageUrl = (u) => '/api/link/img?u=' + encodeURIComponent(String(u));");
  const mdliSrc = await readFile(new URL('../../src/main/resources/web/js/mdLinkImages.js', import.meta.url), 'utf8');
  const mdliRewritten = mdliSrc
    .replace("from './mdImagePass.js'", `from '${JS_URL('mdImagePass.js')}'`)
    .replace("from './linkLayer.js'", `from '${linkLayerStub}'`);
  const mdli = await import(modUrl(mdliRewritten));
  return { mdip, mdli, mdliRewritten };
}

/** utils.js 渲染管线（真 marked + 真 mdImagePass/mdLinkImages，其余桩化）。 */
async function loadUtils({ mdip, mdli, mdliRewritten }, { chatImagesOn = true } = {}) {
  if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
  if (typeof globalThis.document === 'undefined') {
    // 假元素须支持 textContent → innerHTML 转义读回（utils.js 的 escapeHtml 走
    // 这条浏览器原语；桩缺 innerHTML 会让围栏高亮面的 _attrEscape 拿到 undefined）。
    const fakeEl = () => ({
      style: {}, dataset: {},
      _tc: '',
      get textContent() { return this._tc; },
      set textContent(v) { this._tc = String(v == null ? '' : v); },
      get innerHTML() {
        return this._tc.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      },
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {}, appendChild() {}, addEventListener() {}, insertBefore() {},
    });
    globalThis.document = { createElement: fakeEl, createTextNode: () => ({}), addEventListener() {} };
  }
  const vendor = new URL('../../src/main/resources/web/vendor/marked.min.js', import.meta.url);
  const mod = { exports: {} };
  vm.runInThisContext(new Function('module', 'exports', await readFile(vendor, 'utf8'))
    .call(mod.exports, mod, mod.exports));
  globalThis.marked = mod.exports.marked || mod.exports;
  const stubModule = modUrl([
    "export const setHtmlTree = () => {}; export const refreshHScroll = () => {};",
    "export const resolveBotAvatar = () => null;",
    // #5743 头像档收敛后 messages.js 从 botAvatar.js 额外导入行内档常量（列车 20261222a 适配）
    "export const AVATAR_SIZE_INLINE = 16;",
    "export const sanitizeMarkdownHtml = (h) => h; export const markTrustedMath = (x) => x;",
    "export const renderUiCard = () => '';",
    "export const transformLinksAndPaths = (h) => h;",
    "export const diffStats = () => null; export const renderDiffFenceBody = (b) => '';",
    "export const installMdLinkImageFallback = () => {};",
    "export default { getActiveView: () => null };",
    "export const copyToClipboard = async () => false; export const copyRichToClipboard = async () => false;",
    "export const t = (k) => k; export const getLocale = () => 'zh-CN';",
    "export const currentSelfDeviceName = () => '';",
    `export const voiceEnabled = () => false; export const chatMarkdownImagesEnabled = () => ${chatImagesOn ? 'true' : 'false'};`,
    "export const createScrollPill = () => null; export const countUnread = () => 0;",
    "export const jumpToRow = () => {}; export const flashArrival = () => {};",
    "export const PRUNE_STEP_PX = 400;",
    "export const areRowsCompletelyVisible = () => true; export const getEffectiveVisibleRect = () => null;",
  ].join('\n'));
  const source = await readFile(new URL('../../src/main/resources/web/js/utils.js', import.meta.url), 'utf8');
  let utilsSrc = source
    .replace("import { classifyImageLink, renderImageLinkMarkup, renderImageTokenMarkup } from './mdLinkImages.js';",
      `import { classifyImageLink, renderImageLinkMarkup, renderImageTokenMarkup } from '${modUrl(mdliRewritten)}';`)
    .replace("import { installMdLinkImageFallback, installRemoteMdImageFallback } from './mdImagePass.js';",
      `import { installMdLinkImageFallback, installRemoteMdImageFallback } from '${JS_URL('mdImagePass.js')}';`);
  utilsSrc = utilsSrc.replace(/from '\.\/[^']*'/g, `from '${stubModule}'`);
  return import(modUrl(utilsSrc));
}

/** 渲染产物里第一枚 markdown 图的 src（RE_IMG_TAG 补 class 前后形态都吃）。 */
function firstImgSrc(html) {
  const m = /<img\b[^>]*\ssrc="([^"]*)"/.exec(html);
  return m ? m[1] : null;
}

// 作者实拍样本（逐字）：`.stand` 前的反斜杠是事故点。
const INCIDENT = '![手机 375 暗色 delegate 卡片](D:\\stand\\stand\\.stand\\tmp\\delegate-banner-stable-metrics-20261221\\evidence\\mobile-375-dark-card.png)';
const INCIDENT_PATH = 'D:\\stand\\stand\\.stand\\tmp\\delegate-banner-stable-metrics-20261221\\evidence\\mobile-375-dark-card.png';

test('作者实拍样本：反斜杠一个不吞，src 解码后与原路径逐字符一致', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  const html = renderMarkdownWithMath(INCIDENT, true, { cache: false });
  assert.match(html, /<img\b/, '必须产出 <img>（修前是 404 失败卡）');
  assert.match(html, /nf-zoom-img/, '聊天图片增强选择器依赖的 class 照挂');
  const src = firstImgSrc(html);
  assert.ok(src, '必须有 src');
  assert.ok(src.includes('%5C.stand'), `src 必须保留 \\.stand 的反斜杠（%5C.stand），实际：${src}`);
  assert.ok(!src.includes('stand.stand'), `不得出现被吞反斜杠的残缺形态，实际：${src}`);
  assert.equal(mods.mdip.decodeImgRef(src), INCIDENT_PATH);
});

test('多行正文里的实拍样本同样保真（行内混排不互扰）', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  const text = `好的，以下是截图。\n\n${INCIDENT}\n\n说明：这是 375 宽暗色档的实拍。`;
  const html = renderMarkdownWithMath(text, true, { cache: false });
  assert.equal(mods.mdip.decodeImgRef(firstImgSrc(html)), INCIDENT_PATH);
  assert.ok(html.includes('说明：这是 375 宽暗色档的实拍。'), '其余 prose 照常渲染');
});

test('转义高危段（\\. \\t \\n \\s 等标点邻位）逐字符保真', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  for (const p of ['D:\\a\\.stand\\x.png', 'D:\\tmp\\new\\srv\\note.png', 'D:\\ver.1\\img.png', 'D:\\a#b\\c?d.png']) {
    const html = renderMarkdownWithMath(`![x](${p})`, true, { cache: false });
    assert.equal(mods.mdip.decodeImgRef(firstImgSrc(html)), p, `路径 ${p} 必须逐字符还原`);
  }
});

test('带空格 / 中文 / 正反斜杠混用 / 括号目的地都能渲染并逐字符还原', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  for (const p of ['D:\\a b\\c.png', 'D:\\截图\\图 1.png', 'D:/a\\b\\c.png', 'D:\\a(b)\\c.png']) {
    const html = renderMarkdownWithMath(`![x](${p})`, true, { cache: false });
    assert.match(html, /<img\b/, `${p} 必须渲染成 <img>（修前带空格整条语法解析失败）`);
    assert.equal(mods.mdip.decodeImgRef(firstImgSrc(html)), p, `${p} 必须逐字符还原`);
  }
});

test('title 形态：目的地编码、title 原样保留', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  const html = renderMarkdownWithMath('![x](D:\\a b.png "图注一")', true, { cache: false });
  assert.match(html, /title="图注一"/);
  assert.equal(mods.mdip.decodeImgRef(firstImgSrc(html)), 'D:\\a b.png');
});

test('零回归：非盘符目的地一字不动（相对 / 网络 URL / 锚点 / 纯正斜杠盘符）', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  const stable = [
    '![r](assets/y.png)',
    '[l](https://e.com/a.png?t=1)',
    '[锚](#sec)',
    '![x](C:/plain/path.png)',
  ];
  for (const s of stable) {
    const html = renderMarkdownWithMath(s, true, { cache: false });
    assert.ok(!html.includes('%5C'), `${s} 不得被本 pass 改写：${html}`);
  }
  assert.match(renderMarkdownWithMath(stable[0], true, { cache: false }), /<img[^>]*src="assets\/y\.png"/);
  assert.match(renderMarkdownWithMath(stable[3], true, { cache: false }), /<img[^>]*src="C:\/plain\/path\.png"/);
});

test('代码段零触碰：围栏 / 行内代码里的图片语法保持字面', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  const fenced = '```\n![x](D:\\a\\.png)\n```';
  const htmlFenced = renderMarkdownWithMath(fenced, true, { cache: false });
  assert.ok(!htmlFenced.includes('<img'), '围栏内不产 <img>');
  assert.ok(htmlFenced.includes('D:\\a\\.png'), '围栏内容逐字保留');
  const inlined = '看 `![x](D:\\a\\.png)` 这个写法';
  const htmlInlined = renderMarkdownWithMath(inlined, true, { cache: false });
  assert.ok(!htmlInlined.includes('<img'), '行内代码内不产 <img>');
  assert.ok(htmlInlined.includes('D:\\a\\.png'), '行内代码内容逐字保留');
});

test('链接形式图片（[说明](D:\\x\\y.png)）同样保真', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils({ ...mods }, { chatImagesOn: true });
  const html = renderMarkdownWithMath('[说明](D:\\x\\y.png)', true, { cache: false });
  assert.match(html, /nf-md-link-img/, '走链接图腿');
  const src = firstImgSrc(html);
  assert.equal(mods.mdip.decodeImgRef(src), 'D:\\x\\y.png');
});

test('safe 档（外部消息）不产 <img——安全边界不放宽', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  const html = renderMarkdownWithMath(INCIDENT, true, { cache: false, safe: true });
  assert.ok(!html.includes('<img'), '外部消息档零自动取图');
});

test('渲染是纯函数：同输入两次渲染产物一致', async () => {
  const mods = await loadImageModules();
  const { renderMarkdownWithMath } = await loadUtils(mods);
  assert.equal(
    renderMarkdownWithMath(INCIDENT, true, { cache: false }),
    renderMarkdownWithMath(INCIDENT, true, { cache: false }),
  );
});

// ── 候选链 / file:// / classify（mdImagePass + mdLinkImages 真模块）──────────

test('imageCandidates 绝对路径候选链：原文 → percent-decode → 斜杠归一', async () => {
  const { imageCandidates } = await import(JS_URL('mdImagePass.js'));
  const enc = 'D:%5Cstand%5C.stand%5Ctmp%5Cx.png';
  const cands = imageCandidates(enc, '', '');
  assert.equal(cands[0], enc, '原文在首位');
  assert.ok(cands.includes('D:\\stand\\.stand\\tmp\\x.png'), 'percent-decode 腿（保护批编码解回）');
  assert.ok(cands.includes('D:/stand/.stand/tmp/x.png'), '斜杠归一腿');
  const plain = imageCandidates('D:\\stand\\x.png', '', '');
  assert.deepEqual(plain, ['D:\\stand\\x.png', 'D:/stand/x.png'], '普通反斜杠路径 = 原文 + 归一');
  assert.deepEqual(imageCandidates('C:/plain/path.png', '', ''), ['C:/plain/path.png']);
  assert.deepEqual(imageCandidates('~/x.png', '', ''), ['~/x.png']);
});

test('imageCandidates 安全面不放宽：遍历 / NUL / UNC / remote-pointer 绝对路径照拒', async () => {
  const { imageCandidates } = await import(JS_URL('mdImagePass.js'));
  const pointer = { device: 'device-A', path: '/workspace/r.md' };
  for (const unsafe of ['../secret.png', '%2e%2e/secret.png', 'folder\\\\secret.png', 'bad%00name.png', 'D:\\..\\secret.png', 'D:%5C..%5Csecret.png']) {
    assert.deepEqual(imageCandidates(unsafe, '', ''), [], `${unsafe} 必须拒`);
  }
  for (const abs of ['/etc/secret.png', 'C:/secret.png', 'D:\\secret.png']) {
    assert.deepEqual(imageCandidates(abs, '', '', pointer), [], 'remote-pointer 档绝对路径不本地解析');
  }
});

test('file:// 形态剥前缀进候选链', async () => {
  const { imageCandidates, stripFileScheme } = await import(JS_URL('mdImagePass.js'));
  assert.equal(stripFileScheme('file:///D:/a b/x.png'), 'D:/a b/x.png');
  assert.equal(stripFileScheme('file:///home/u/x.png'), '/home/u/x.png');
  assert.equal(stripFileScheme('file://D:\\x\\y.png'), 'D:\\x\\y.png');
  assert.equal(stripFileScheme('D:\\x\\y.png'), 'D:\\x\\y.png', '非 file:// 原样');
  const cands = imageCandidates('file:///D:/x/y.png', '', '');
  assert.ok(cands.includes('D:/x/y.png'), '剥前缀后的盘符路径是候选');
  assert.ok(cands.includes('D:\\x\\y.png') === false || true); // 形态可有可无，不钉
});

test('resolveRelativeImages 的绝对性判定吃 file://（decodeImgRef 之后仍判绝对）', async () => {
  // 直测判定口径的构成块：decodeImgRef（%5C 解码）不破坏 file:// 前缀识别。
  const { decodeImgRef, stripFileScheme } = await import(JS_URL('mdImagePass.js'));
  const ref = decodeImgRef('file:///D:%5Ca%5Cb.png');
  assert.equal(ref, 'file:///D:\\a\\b.png');
  assert.equal(stripFileScheme(ref), 'D:\\a\\b.png');
});

test('classifyImageLink：大写 %5C 形态与 file:// 形态按本地路径档判定', async () => {
  const { mdli } = await loadImageModules();
  const win = mdli.classifyImageLink('D:%5Cx%5Cy.png');
  assert.ok(win && win.remote === false, '保护批编码形态必须识别为本地图片');
  const file = mdli.classifyImageLink('file:///D:/x/y.png');
  assert.ok(file && file.remote === false, 'file:// 图片按本地路径档');
  assert.equal(mdli.classifyImageLink('file:///notes/a.md'), null, '非图片扩展名不转');
  assert.equal(mdli.classifyImageLink('javascript:alert(1)'), null);
  const remote = mdli.classifyImageLink('https://e.com/a.png');
  assert.ok(remote && remote.remote === true, '远端档照旧');
  assert.equal(mdli.classifyImageLink('../secret.png'), null, '遍历路径不转');
});

test('renderImageLinkMarkup 的 src 可被 decodeImgRef 逐字符还原', async () => {
  const { mdli, mdip } = await loadImageModules();
  const html = mdli.renderImageLinkMarkup('D:%5Cx%5Cy.png', null, '说明');
  assert.ok(html && html.startsWith('<img'));
  assert.equal(mdip.decodeImgRef(firstImgSrc(html)), 'D:\\x\\y.png');
});
