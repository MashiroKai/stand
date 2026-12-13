// outputTag.js — `<report>` 用户可见块的聊天面摘除/展开（report 块可见性批，
// 作者令 2026-11-20：单机制迁移，旧 `<output>` 字样按普通文本处理）。
//
// 两层分工：
//   · 管线透明面 = utils.js 的源级提取 pass（标签不现形、内容照渲染，opt-in
//     `opts.report`）—— 只有明确要读 report 文档的面才传；
//   · 聊天摘除面 = 本模块：气泡源文本有平衡 `<report>` 对时，正常态只渲染
//     块内内容（框外思考/工具叙述一概不显示——过程行本就 nf-tucked，摘除
//     的是气泡内的框外正文）；turn-header 角标展开（现看思考过程与工具结果
//     的入口）⇒ 过程行揭开 + 气泡切换为**原文全量**渲染——连 `<report>` 标签
//     语法本身也原样现形（escapeHtml 纯文本，pre-wrap）。
//
// 范围（作者裁定 2026-11-20：源头打标，不按窗口/渠道归属推断）：本模块的摘除面
// 只落在 isReportDisciplineFace 判真的行上（判定见下方单点头注；2026-12-13 二批起
// 判据 = 会话身份 > 帧戳，2026-12-14 三批起 temp 与根会话同口径）。判假的行
// （非根会话的自由面）一个字节都不经过摘除——既有展示逐字保留。
//
// 降级语义：无 report 块的旧内容照常全显（不吞历史消息）；流式中间态散标签由
// utils.js 转义为字面文本，不炸不吞。平衡闸 = utils.js `_outputTagsBalancedOn`
// （单点，`extractOutputInner` 复用之）。
//
// 两相渲染面（report-filter-gap 批 2026-11-22）：历史回放/上滑分页都先落纯文本
// 再 rAF 升级——第一相文本必须由 [[outputFirstPaintText]] 收口，否则升级批落地
// 前（手机端可很长）气泡暴露 `<report>` 源语法。
//
// 依赖方向：本模块只 import utils.js（单向）；turnGroup.js / chat.js /
// persistence.js import 本模块。utils.js 不得反向 import（无环）。

import { escapeHtml, extractOutputInner } from './utils.js';
import './mdRender.js';
import { setHtmlTree } from './dom.js';

/** True when `text` carries ≥1 balanced `<report>...</report>` pair (fence-aware,
 *  same single implementation as the channel side). A text without any block —
 *  narration, legacy content, tags that only live inside a code fence — is NOT a
 *  report message: the caller renders it in full, exactly as before. */
export function hasOutputBlock(text) {
  return extractOutputInner(text) !== null;
}

/**
 * 报告纪律面判据**单点**。
 *
 * 历史（2026-12-13 一批，作者实机打回）：纪律面曾挂在逐条消息的服务端身份戳
 * （`m.isRoot === true`）上；该戳只在 WS 帧上由 `AgentActor.stampSourceIdentity`
 * 打，落盘面从不写它 ⇒ 历史回放/重连时判假。一批的修法是「戳缺席才退回会话身份」。
 *
 * 🔴 2026-12-13 二批（作者实机**再次**打回：空 `<report></report>` 仍渲染空白气泡 +
 * 空白 footer）：一批把**服务端明示的 false 当作不可推翻**，而实机根会话恰恰每帧
 * 都带 `isRoot:false`——根会话在 bot 模式安装里就是 bot-default 的会话（
 * `bots/bots.json` 的 `bot-default.sessionId`），服务端戳当时用 `!isTempOrBot` 把
 * bot 绑定会话整体否掉（落盘实证：`/sessions/<根会话>.ui.json` 末条 AI 行
 * `"isRoot": false`）。于是「戳优先」= 纪律面整条失效，空块走非纪律腿渲染出空气泡 +
 * 空 footer。会话类型的第二条闸（`conversational`）同样把 bot 绑定根会话判成普通对话
 * 会话，双重失效。
 *
 * 🔴 2026-12-14 三批（作者裁定，作者 temp 会话内点选）：**temp 的显示面与根会话
 * 完全同口径**——带块只显块内正文、零块折进角标、空块对整行收起。此前 ① 的
 * 「temp 恒非纪律面（防误吞临时会话的自由回复）」例外随裁定撤销。
 *
 * 契约（三批定稿；2026-12-14 真机形态批修订，验收退回单 #4754）：**会话身份 > 帧戳**
 *   ① 会话身份判真 ⇒ 纪律面。**优先于戳**，两条身份路：
 *      · 根 Agent 会话（`rootAgentSession`：清单行 `agentName === 'Nebula'`，见
 *        rootName.isRootAgentSession）——本会话的助手回复就是根回复。戳缺席、戳
 *        错否（bot 绑定会话的历史形态）都必须被会话身份纠正，否则二批要修的
 *        症状原样复发；
 *      · temp 壳会话（`tempSession`：清单行 `sessionKind === 'temp'`，见
 *        rootName.isTempSessionRow；2026-12-14 真机形态批补）——作者裁定 temp
 *        与根会话**完全同口径**，但真机 temp 清单行无 `agentName`（实读
 *        `sessions/_index.json`：127 条 temp 行 0 条带），落盘行戳恒 false
 *        （`AgentActor.stampSourceIdentity` 仍排除 temp），三批的两条路在真机
 *        形态全不成立 ⇒ 纪律面整条失效（夹具默认 `agentName='Nebula'` 把 temp
 *        建模成根会话，测不出来）。清单行的 sessionKind 是会话创建 API 明示写入
 *        的身份事实（`POST /api/sessions` 带 `sessionKind:'temp'`，`SessionMeta`
 *        持久化、清单帧原样下发），与 DOM 壳（`sessionKindOf`，三批撤的那条）
 *        不同源：撤的是「壳判据」，不是这份清单事实。
 *   ② 非根非 temp 会话 ⇒ 只有服务端**明示** true 才走纪律面（兜底安全边界不变：
 *      delegate / 非根 bot / 普通会话的裸文本逐字不变，绝不因兜底被吞——
 *      `stampSourceIdentity` 只给根 Agent 自己的帧写 true，这些会话的戳恒 false，
 *      自然落在自由面；本批未动后端戳）。
 *
 * `sessionKind`（2026-12-14 真机形态批修订）：**清单行**的 `sessionKind === 'temp'`
 * 经 `tempSession` 入参重新参与判定（上面 ① 的第二路）；DOM 壳与 `sessionKindOf`
 * 依旧不参与。纯函数、绝不抛。
 */
export function isReportDisciplineFace({ stamp, rootAgentSession, tempSession }) {
  if (rootAgentSession === true || tempSession === true) return true;
  return stamp === true;
}

/** Zero-block root face (作者令 2026-11-22 裁定 C，修订 2026-11-21 零块可见性批).
 *  A ROOT text bubble whose source has no balanced pair is a process narration —
 *  the report-block design (openspec report-block-visibility) says outside text
 *  folds into the turn badge. It is therefore stamped `data-nf-zero-output` +
 *  `_nfZeroFull` and FOLDED by default (`hidden`); the turn-header badge — the
 *  only expand entry for a block-less turn — unfolds it (full text / raw source)
 *  and folds it back. Content is kept, never dropped.
 *
 *  🔴 `fold = false`（2026-12-13 二批，跨批回归修复）：零块折叠的**前提**是「这一
 *  行是某一轮的终态、有角标可展开」。历史/夹具里那种「既无 `terminal` 也无
 *  `durationMs`」的纯文本行没有角标 ⇒ 折起来 = 正文无处可开、行高恒 0（#4716 实测：
 *  `chat-search-unified-b0/b1`、`chat-search-xsession-b1` 的命中矩形高度 0）。
 *  与本模块头注「无 report 块的旧内容照常全显（不吞历史消息）」一致：这类行**不打
 *  任何戳**，正文、footer 与改前逐字一致。 */
export function markZeroBlockFace(bubble, fullText, fold = true) {
  if (!bubble) return;
  if (!fold) return; // 无展开入口的存量行：正文照常可见，零戳（见上）
  bubble.dataset.nfZeroOutput = '1';
  bubble._nfZeroFull = fullText;
  bubble.classList.remove('nf-output-raw');
  bubble.hidden = true;
  stampRow(bubble, 'nfZeroRow');
}

/**
 * Row-level admission stamp for the two fold faces（2026-12-13 修复批）。
 *
 * 旧的收起判据写在 CSS 的 `:has(> .bubble[...])` 上——它要求气泡是 `.row` 的**直接**
 * 子元素，且只在 `#chat` 作用域内成立；历史分页面（`.history-page`）与任何中间包一层
 * 的渲染腿都漏判，于是「空块」行照旧留一枚空白 footer（作者 12:12 实拍）。改为在
 * **同一处**（面盖章点）把行也标出来：容器/层级再怎么变，`[data-nf-*] .row` 都命中。
 */
function stampRow(bubble, key) {
  // 气泡侧恒打（面盖章点往往早于 `row.appendChild(bubble)`，此时 closest 还拿不到行）：
  // CSS 同时接受 `:has(> .bubble[key])` 与行侧键两条路。
  if (bubble.dataset) bubble.dataset[key] = '1';
  const row = bubble.closest ? bubble.closest('.row') : null;
  if (row && row.dataset) row.dataset[key] = '1';
}

/** Fold/unfold swap for a zero-block root bubble (driven by the turn-header badge,
 *  turnGroup.js). expanded = visible, full raw source (tags verbatim, pre-wrap);
 *  collapsed = folded (hidden), content rendered for the next expand. No-op on
 *  bubbles never stamped. */
export function setZeroBlockExpanded(bubble, expanded) {
  if (!bubble || bubble._nfZeroFull === undefined) return;
  const row = bubble.closest ? bubble.closest('.row') : null;
  if (expanded) {
    bubble.hidden = false;
    // 主窗零块角标批（作者裁定 2026-12-14）：展开态行回显戳——
    // nf-hide-main-non-report 档下零块行整行 display:none，泡揭了行还藏着；
    // 行侧 + 气泡侧双形态戳（stampRow 同款双路）让 chat.css 的展开回显规则
    // 把行掀开。收回即摘戳，行回到收起档。
    bubble.dataset.nfZeroExpanded = '1';
    if (row && row.dataset) row.dataset.nfZeroExpanded = '1';
    bubble.classList.add('nf-output-raw');
    setHtmlTree(bubble, '<pre class="nf-output-raw-pre">' + escapeHtml(bubble._nfZeroFull) + '</pre>');
  } else {
    bubble.classList.remove('nf-output-raw');
    delete bubble.dataset.nfZeroExpanded;
    if (row && row.dataset) delete row.dataset.nfZeroExpanded;
    bubble.hidden = true;
    setHtmlTree(bubble, window.renderMarkdown(bubble._nfZeroFull, { report: true }));
  }
}

/** First-paint text for the two-phase history render (作者报障 2026-11-22 09:04
 *  「消息气泡退化为原 md report 块」). persistence.js 的历史回放腿与上滑分页腿
 *  都是**两相**渲染：先 `textContent = 源文本`（成本低，先让行有内容），再经
 *  rAF 升级批换成 markdown/摘除面。第一相此前吐的是**源文本**——于是 root 面
 *  含平衡 `<report>` 块的气泡，在升级批落地前看到的就是「裸标签 + 未渲染
 *  markdown」的原报告块；手机端这一窗口可以被拉得很长（后台标签 rAF 挂起 /
 *  长历史跨数百帧 / 分页批与手势抢帧），作者实拍正是这一相。
 *
 *  修法 = 第一相就同终相：root 面（`opts.report`）且有平衡块 ⇒ 只显块内正文
 *  （标签零暴露）；无块 / 非 root ⇒ 源文本原样（与终相同相——零块全文可见是
 *  裁定，不是降级）。纯函数、绝不抛。 */
export function outputFirstPaintText(text, opts) {
  const src = String(text == null ? '' : text);
  if (!(opts && opts.report)) return src;
  const inner = extractOutputInner(src);
  return inner === null ? src : inner;
}

/** In-flight replay face (report-filter-gap 追加批 2026-11-22). The reconnect
 *  replay (chat/historyReplay.js) and the sidebar popup replay (sidebar.js) rebuild
 *  a text bubble synchronously from the in-flight buffer. Their identity comes from
 *  the server-stamped frame mark carried by state.sessionTextIdentity (or the
 *  pendingRestore payload) — `root !== true` ⇒ returns false and the caller keeps
 *  its legacy full-text render bit-identical. Root ⇒ the same report face as the
 *  main legs: streaming = extracted block body (partial tags hidden, cursor kept);
 *  terminal = applyOutputFace, zero-block = full text + zero-block stamp. The bubble
 *  is stamped `_nfIsRoot` so later live frames keep the report face. */
export function applyReplayFace(bubble, text, { root, streaming, cache }) {
  if (root !== true) return false;
  bubble._nfIsRoot = true;
  const src = String(text || '');
  if (streaming) {
    const partial = extractOutputInner(src) === null && /<\/?report>/.test(src);
    const vis = partial ? '' : outputFirstPaintText(src, { report: true });
    bubble.hidden = !vis.trim();
    bubble.innerHTML = window.renderMarkdown(vis, { report: true, stream: true }) + '<span class="cursor"></span>';
    return true;
  }
  if (applyOutputFace(bubble, src)) return true;
  bubble.innerHTML = window.renderMarkdown(src, cache === undefined ? { report: true } : { report: true, cache });
  markZeroBlockFace(bubble, src);
  return true;
}

/** Quote-snapshot display text (2026-11-21 作者令「引用的内容应该去掉report块的语法，
 *  直接显示渲染后的纯文字」). Display-side only — the stored snapshot keeps its
 *  raw source. With ≥1 balanced block ⇒ the rendered plain text of the block
 *  bodies (tags gone, markdown resolved to text). Without a block ⇒ the full
 *  source text, unchanged. */
export function displayOutputText(text) {
  const src = String(text || '');
  const inner = extractOutputInner(src);
  if (inner === null) return src;
  const html = window.renderMarkdown(inner, { parseVoice: false, cache: false });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body.textContent || '').trim();
}

/** Post-face emptiness (footer-leak 二批 2026-12-01, 作者 16:11「没有report块包裹的
 *  消息，也输出了footer」): true when the RENDERED face carries no visible content —
 *  an empty/whitespace-only `<report>` pair, or a body whose only blocks were
 *  folded/removed process nodes (details.nf-human-details). Non-text visuals
 *  (img/svg/table/mermaid…) still count as content. Pure predicate over the
 *  post-face DOM — self-contained spec: scripts/tests/chat-empty-output-footer.test.mjs. */
export function isOutputFaceEmpty(el) {
  if (!el) return true;
  if ((el.textContent || '').trim()) return false;
  return !el.querySelector('img,video,audio,iframe,canvas,svg,hr,table,.mermaid');
}

/** Normal-face render: tags invisible, only the wrapped content visible.
 *  Returns false when the text has no balanced pair (caller renders the full
 *  text as before — the legacy fallback). On match the bubble is stamped
 *  `data-nf-output="1"` + `bubble._nfOutputFull = fullText` for the expand
 *  face, and the inner content is rendered into it. An EMPTY pair renders as an
 *  empty (hidden) bubble — the block is complete, it just carries no text.
 *  footer-leak 二批：盖面（含过程块移除）后可见内容为零 ⇒ 另盖
 *  `data-nf-empty-output="1"`，chat.css 据此整行收起（同 .row-empty-final 口径：
 *  不渲染 footer、不留空行与游离时间戳；DOM 保留，turnGroup 仍读
 *  terminal/nfPhrase/data-ts，角标照旧）。五条渲染腿（live chat.js:919 / 同步回放
 *  persistence.js:775 / 延迟升级 persistence.js 两处 / applyReplayFace）全走本函数，
 *  戳是单点。面重算时非空 ⇒ 摘戳（同一气泡回合边界二次 finish 不残留旧戳）。 */
export function applyOutputFace(bubble, fullText, mainChat = false) {
  const inner = extractOutputInner(fullText);
  if (inner === null) return false;
  bubble.dataset.nfOutput = '1';
  bubble._nfOutputFull = fullText;
  setHtmlTree(bubble, inner.trim() ? window.renderMarkdown(inner) : '');
  // 主会话不再提供过程抽屉；保留 human 卡片并移除其框外过程。
  if (mainChat || bubble.closest('#chat')) bubble.querySelectorAll('details.nf-human-details').forEach(el => el.remove());
  if (isOutputFaceEmpty(bubble)) {
    bubble.dataset.nfEmptyOutput = '1';
    stampRow(bubble, 'nfEmptyRow');
  } else {
    delete bubble.dataset.nfEmptyOutput;
    const row = bubble.closest ? bubble.closest('.row') : null;
    if (row && row.dataset) delete row.dataset.nfEmptyRow;
  }
  bubble.hidden = !inner.trim();
  return true;
}

/** Expand-face swap, driven by the turn-header badge toggle (turnGroup.js):
 *  expanded = the FULL RAW source, `<report>` tags verbatim (escaped plain
 *  text, pre-wrap); collapsed = back to the report-only render. No-op on
 *  bubbles that never went through applyOutputFace. */
export function setOutputExpanded(bubble, expanded) {
  if (!bubble || !bubble._nfOutputFull) return;
  if (expanded) {
    bubble.hidden = false;
    bubble.classList.add('nf-output-raw');
    setHtmlTree(bubble, '<pre class="nf-output-raw-pre">' + escapeHtml(bubble._nfOutputFull) + '</pre>');
  } else {
    bubble.classList.remove('nf-output-raw');
    const inner = extractOutputInner(bubble._nfOutputFull);
    bubble.hidden = inner === null || !inner.trim();
    setHtmlTree(bubble, inner === null || !inner.trim() ? '' : window.renderMarkdown(inner));
  }
}
