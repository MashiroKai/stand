// chat-empty-output-footer.test.mjs — footer-leak 二批红测（2026-12-01 作者 16:11
// 「现在还是有footer泄露，可能是你那些没有report块包裹的消息，也输出了footer」）。
// 契约：root report 面盖面后**可见内容为零**（空 <report> / 纯空白 / 仅含被移除的
// details.nf-human-details）⇒ outputTag.applyOutputFace 盖 data-nf-empty-output，
// chat.css `#chat .row:has(> .bubble[data-nf-empty-output])` 整行收起（同
// .row-empty-final 口径：不渲染 footer、不留空行与游离时间戳；DOM 保留，角标照旧）。
// 载体：node 直跑——outputTag.js 的相对导入按 data:URL 桩替换，配一枚最小元素桩。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const ROOT = new URL('../../', import.meta.url);

/** 最小元素桩：innerHTML / dataset / hidden / remove / querySelector(All) / textContent。 */
function el(html = '', tag = 'div', cls = '') {
  const node = {
    tagName: tag.toUpperCase(),
    className: cls,
    innerHTML: html,
    hidden: false,
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    parentNode: null,
    get textContent() {
      // 真实 DOM 语义：自身文本 + 已解析子元素的文本。
      return node.innerHTML.replace(/<[^>]*>/g, '') + node._children.map(c => c.textContent).join('');
    },
    remove() {
      if (node.parentNode) {
        const i = node.parentNode._children.indexOf(node);
        if (i >= 0) node.parentNode._children.splice(i, 1);
        node.parentNode = null;
      }
    },
    _children: [],
    appendChild(c) { node._children.push(c); c.parentNode = node; return c; },
    querySelectorAll(sel) {
      if (sel === 'details.nf-human-details') {
        return node._children.filter(c => c.tagName === 'DETAILS' && /nf-human-details/.test(c.className));
      }
      return [];
    },
    querySelector(sel) {
      // 空面判据的非文本可视元素护栏：img/svg/table/… 在 innerHTML 里按标签名找
      // （选择器为逗号列表，逐 token 判）。
      for (const token of String(sel).split(',')) {
        const m = /^\s*(img|video|audio|iframe|canvas|svg|hr|table)\s*$/.exec(token);
        if (m) { if (new RegExp('<' + m[1] + '\\b').test(node.innerHTML)) return {}; continue; }
        if (token.trim() === '.mermaid' && /mermaid/.test(node.innerHTML)) return {};
      }
      return null;
    },
    closest() { return null; },
  };
  return node;
}

async function loadOutputTag() {
  const source = await readFile(new URL('src/main/resources/web/js/outputTag.js', ROOT), 'utf8');
  const stubs = [
    // extractOutputInner 桩：平衡 <report>…</report> ⇒ 块内原文；否则 null。
    "const extractOutputInner = (src) => { const m = /<report>([\\s\\S]*?)<\\/report>/.exec(String(src == null ? '' : src)); return m ? m[1] : null; };",
    "const escapeHtml = (s) => String(s);",
    // setHtmlTree 桩 = 真实序列的第一相：解析成子元素（details ⇒ 可移除子节点桩），
    // 其余整串进 innerHTML —— 移除 pass 才有东西可移。
    "const setHtmlTree = (el, html) => {" +
    "  el._children = [];" +
    "  const srcStr = String(html);" +
    "  const detailsRe = /<details\\s+class=\"nf-human-details\">([\\s\\S]*?)<\\/details>/g;" +
    "  const kept = []; let m;" +
    "  while ((m = detailsRe.exec(srcStr))) kept.push(m[1]);" +
    "  if (kept.length) {" +
    "    el.innerHTML = '';" +
    "    for (const k of kept) {" +
    "      const d = { tagName: 'DETAILS', className: 'nf-human-details', parentNode: el, remove() { const i = el._children.indexOf(d); if (i >= 0) el._children.splice(i, 1); d.parentNode = null; }, get textContent() { return k.replace(/<[^>]*>/g, ''); } };" +
    "      el._children.push(d);" +
    "    }" +
    "  } else { el.innerHTML = srcStr; }" +
    "};",
    "globalThis.window = { renderMarkdown: (md) => String(md) };",
  ].join('\n');
  // strip：带 from 的相对导入 + 副作用相对导入（`import './mdRender.js';` 无 from）。
  const stripped = source.replace(/^import (?:[^;]+ from )?'\.\/[^']+';.*$/gm, '');
  return import('data:text/javascript,' + encodeURIComponent(stubs + '\n' + stripped));
}

test('空 <report></report> ⇒ 盖 data-nf-empty-output（行收起戳）', async () => {
  const { applyOutputFace } = await loadOutputTag();
  const b = el();
  assert.equal(applyOutputFace(b, '<report></report>', true), true);
  assert.equal(b.dataset.nfEmptyOutput, '1');
  assert.equal(b.hidden, true);
});

test('纯空白 <report>   </report> ⇒ 盖戳', async () => {
  const { applyOutputFace } = await loadOutputTag();
  const b = el();
  assert.equal(applyOutputFace(b, '<report>   </report>', true), true);
  assert.equal(b.dataset.nfEmptyOutput, '1');
});

test('仅含 details.nf-human-details 的 report（主会话移除后）⇒ 盖戳', async () => {
  const { applyOutputFace } = await loadOutputTag();
  const b = el();
  const d = el('<summary>过程</summary>', 'details', 'nf-human-details');
  b.appendChild(d);
  assert.equal(applyOutputFace(b, '<report><details class="nf-human-details"><summary>过程</summary>思考中</details></report>', true), true);
  // 盖面重写 innerHTML 后过程块被移除 ⇒ 可见内容为零 ⇒ 盖戳。
  assert.equal(b.dataset.nfEmptyOutput, '1');
  assert.equal(b.hidden, false); // hidden 沿用源文判据（inner 非空），行级收起交给 CSS
});

test('有正文的 report ⇒ 不盖戳；同泡二次盖面非空 ⇒ 旧戳摘除（回合边界不残留）', async () => {
  const { applyOutputFace } = await loadOutputTag();
  const b = el();
  assert.equal(applyOutputFace(b, '<report>正文一段</report>', true), true);
  assert.equal(b.dataset.nfEmptyOutput, undefined);
  assert.equal(b.hidden, false);
  // 回合边界同一气泡二次 finish：先空后面
  assert.equal(applyOutputFace(b, '<report></report>', true), true);
  assert.equal(b.dataset.nfEmptyOutput, '1');
  assert.equal(applyOutputFace(b, '<report>补一段正文</report>', true), true);
  assert.equal(b.dataset.nfEmptyOutput, undefined);
});

test('report 仅含非文本可视块（img）⇒ 不盖戳（不算空面）', async () => {
  const { applyOutputFace } = await loadOutputTag();
  const b = el();
  assert.equal(applyOutputFace(b, '<report><img src="x.png"></report>', true), true);
  assert.equal(b.dataset.nfEmptyOutput, undefined);
});

test('无平衡 report 块的文本 ⇒ 不盖戳（零块面走 markZeroBlockFace，非本批范围）', async () => {
  const { applyOutputFace } = await loadOutputTag();
  const b = el();
  assert.equal(applyOutputFace(b, '普通叙述，没有块', true), false);
  assert.equal(b.dataset.nfEmptyOutput, undefined);
});

test('chat.css 落了整行收起规则（wiring 守卫）', async () => {
  const css = await readFile(new URL('src/main/resources/web/css/chat.css', ROOT), 'utf8');
  assert.match(css, /#chat \.row:has\(> \.bubble\[data-nf-empty-output\]\)\s*\{\s*display:\s*none;/);
});

test('persistence.js 延迟腿落了先行空面戳（升级批前 footer 不闪一帧）', async () => {
  const src = await readFile(new URL('src/main/resources/web/js/persistence.js', ROOT), 'utf8');
  assert.match(src, /nfDeferOutput = '1'/);
  assert.match(src, /bubble\.dataset\.nfEmptyOutput = '1'/);
});

// ═══ 2026-12-13 修复批（作者实机打回 Bug 2：空白小气泡 + 空白 footer 两连）═══════
// 判据三件：① 空面/零块面同时给**行级键**打标（容器与层级无关的收起判据）；
// ② chat.css 落了不依赖 `#chat`/直接子元素的行级规则（历史分页面同样命中）；
// ③ 纪律面判据单点 isReportDisciplineFace —— 落盘行缺 isRoot 戳时按会话身份兜底，
//    但**显式 false 绝不推翻**（非 root 会话的回复不得被吞）。

test('空面 ⇒ 同时盖行级空面键（容器无关收起判据的载体）', async () => {
  const { applyOutputFace } = await loadOutputTag();
  const b = el();
  assert.equal(applyOutputFace(b, '<report></report>', true), true);
  assert.equal(b.dataset.nfEmptyRow, '1');
});

test('零块面（markZeroBlockFace）⇒ 同时盖行级零块键（footer 不提）', async () => {
  const { markZeroBlockFace } = await loadOutputTag();
  const b = el();
  markZeroBlockFace(b, 'Noted (intermediate output from in-flight delegate; staying silent).');
  assert.equal(b.dataset.nfZeroRow, '1');
  assert.equal(b.dataset.nfZeroOutput, '1');
  assert.equal(b.hidden, true);
});

test('chat.css 落了容器无关的行级收起规则（历史分页面/非直接子元素同样命中）', async () => {
  const css = await readFile(new URL('src/main/resources/web/css/chat.css', ROOT), 'utf8');
  assert.match(css, /\.row\[data-nf-empty-row\][\s\S]{0,120}\{\s*display:\s*none;/);
  assert.match(css, /\.row\[data-nf-zero-row\] > \.duration-badge[\s\S]{0,120}\{\s*display:\s*none;/);
});

test('纪律面判据：戳优先、缺席按会话身份兜底、显式 false 绝不推翻、会话型恒假', async () => {
  const { isReportDisciplineFace } = await loadOutputTag();
  // 服务端明示 true ⇒ 纪律面（逐字旧行为）
  assert.equal(isReportDisciplineFace({ stamp: true, conversational: false, rootAgentSession: false }), true);
  // 服务端明示 false ⇒ 非纪律面（非 root 回复不得被吞 = 兜底安全边界）
  assert.equal(isReportDisciplineFace({ stamp: false, conversational: false, rootAgentSession: true }), false);
  // 戳缺席 + 根 Agent 会话 ⇒ 纪律面（真机形态：落盘行从不写 isRoot）
  assert.equal(isReportDisciplineFace({ stamp: undefined, conversational: false, rootAgentSession: true }), true);
  // 戳缺席 + 非根会话 ⇒ 非纪律面（普通会话逐字不变）
  assert.equal(isReportDisciplineFace({ stamp: undefined, conversational: false, rootAgentSession: false }), false);
  // 对话型会话（bot/temp）恒非纪律面，即使会话属于根 Agent
  assert.equal(isReportDisciplineFace({ stamp: undefined, conversational: true, rootAgentSession: true }), false);
  assert.equal(isReportDisciplineFace({ stamp: true, conversational: true, rootAgentSession: true }), false);
});
