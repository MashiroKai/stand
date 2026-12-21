// chat/groupAskCard.js — 群聊窗问题卡（批3 · 群聊 Bot · GBP-REQ-008 / GBP-SCN-020 /
// GBP-SCN-022）。
//
// 视图 = 同 `requestId` 的 `kind='ask'` 行 + 全部 `kind='ask_answer'` 行**聚合**成一枚
// 卡（每题独立、可不同人答、已答题显示答者身份）。`ask_answer` 行本身不上独立气泡
// —— 折叠进卡（聚合视图是唯一可见面）；「老客户端遇未知 kind 降级为文本（不丢行）」
// 的兼容面在卡之外（渲染层 kind-blind 文本路径），本模块只服务新客户端的聚合视图。
//
// DOM 复用 bot 会话问题卡的既有类族（`.option-box` / `.option-q` / `.option-btn` /
// `.option-opts`，css/chat.css askuser 段）—— 同一视觉语言，禁第二套卡样式。
//
// 答案流（先答先得 = **服务端**裁决，定案 2；本卡只保证展示一致）：点选项 → 提交键
// → 群消息 `kind='ask_answer'`（body=`{requestId,questionId,answer}`，答者 =
// 鉴权身份）。已答题（任何人先答，含自己）⇒ 卡内只读（答案文本 + 答者头像/名字）；
// 409 `already_answered` 由调用方（messages.sendGroupAskAnswer）toast + 记冲突态，
// 本卡把未答位改显冲突提示（含既有答者 chip），不再给作答面。
// 批4 项2（GBP-SCN-020/022）：部分已答 ⇒ 卡尾「提前送回」入口；`groupAskClosed`
// 到达 ⇒ 失效/已送回只读态（`.is-closed` + 状态行，无任何作答面）。
//
// 聚合展示的先答先得口径：按行 `createdAt` 取首条，后到行不覆盖（服务端已按
// (conversation, requestId, questionId) 唯一裁决，这里是渲染侧的同向保险）。
// 🔴 `secret` 题不进群是**服务端**职责（GBP-SCN-021）；到达即畸形载荷 ⇒ 跳过该题
//（降级不整卡丢），禁在本模块给 secret 题造作答面。

import { t } from '../i18n.js';
import { createAvatarElement } from '../avatarRender.js';
import { renderMarkdownWithMath } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import { buildAskPreviewNode } from '../askMediaPreview.js';

/** kind='ask' 行 body 解析（唯一入口）。畸形 / 缺 requestId / 无有效题 ⇒ null
 *  （调用方退回普通文本行 —— 降级不丢行）。
 *  批2（台账 #5768，2026-12-22）：选项兼容两种形态——旧 `["甲","乙"]` 串与批2 起的
 *  对象 `{label, description?, preview?}`（引擎 GroupAskBridge.planFromItems 出卡），
 *  还原原会话 askuser 选项卡的说明与预览体验。 */
export function parseGroupAskBody(m) {
  if (!m || m.kind !== 'ask' || typeof m.body !== 'string' || !m.body) return null;
  let p;
  try { p = JSON.parse(m.body); } catch { return null; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const requestId = typeof p.requestId === 'string' ? p.requestId.trim() : '';
  if (!requestId) return null;
  if (!Array.isArray(p.questions) || p.questions.length === 0) return null;
  const questions = [];
  for (const q of p.questions) {
    if (!q || typeof q !== 'object') continue;
    if (q.secret === true) continue; // secret 不进群（GBP-SCN-021）；到达即畸形 ⇒ 跳题
    const id = (typeof q.id === 'string' || typeof q.id === 'number') ? String(q.id).trim() : '';
    if (!id) continue;
    questions.push({
      id,
      question: typeof q.question === 'string' ? q.question : '',
      // 批2：串形态（旧卡体）⇒ label-only；对象形态 ⇒ label + 可选 description/preview。
      // 畸形成员整条跳过（与题面跳过同纪律）；description 空白归缺席；preview 非空对象逐字透传。
      options: Array.isArray(q.options)
        ? q.options.map((o) => {
            if (typeof o === 'string') {
              const label = o.trim();
              return label ? { label } : null;
            }
            if (o && typeof o === 'object' && !Array.isArray(o)) {
              const label = typeof o.label === 'string' ? o.label.trim() : '';
              if (!label) return null;
              const out = { label };
              if (typeof o.description === 'string' && o.description.trim()) {
                out.description = o.description.trim();
              }
              if (o.preview && typeof o.preview === 'object' && !Array.isArray(o.preview)) {
                out.preview = o.preview;
              }
              return out;
            }
            return null;
          }).filter(Boolean)
        : [],
      multiple: q.multiple === true,
    });
  }
  return questions.length ? { requestId, questions } : null;
}

/** 聚合同 `requestId` 的全部作答（唯一聚合实现；先答先得展示口径）。
 *  @returns {Map<string, {questionId:string, answer:string, senderId:string, at:number, id:any}>}
 */
export function collectGroupAskAnswers(msgs, requestId) {
  const byQuestion = new Map();
  for (const m of msgs || []) {
    if (!m || m.kind !== 'ask_answer') continue;
    let p;
    try { p = JSON.parse(m.body); } catch { continue; }
    if (!p || typeof p !== 'object' || p.requestId !== requestId) continue;
    const qid = (typeof p.questionId === 'string' || typeof p.questionId === 'number')
      ? String(p.questionId).trim() : '';
    if (!qid) continue;
    const at = Date.parse(m.createdAt) || (Number(m.createdAtMs) || 0);
    const prev = byQuestion.get(qid);
    if (prev && (prev.at || 0) <= at) continue; // 先答先得（同刻保留先到行）
    byQuestion.set(qid, {
      questionId: qid,
      answer: typeof p.answer === 'string' ? p.answer : '',
      senderId: String(m.senderId || ''),
      at,
      id: m.id,
    });
  }
  return byQuestion;
}

/** 卡内容签名（keyedDiff 复用腿的就地重组判据）：requestId + 题数 + 逐题答者态 +
 *  失效态 + 同题冲突态。答者行到达 / 我方乐观翻面 / 409 冲突 / `groupAskClosed`
 *  到达 ⇒ 签名变化 ⇒ 卡行 recompose（同帧同一份 spec）。
 *  `state`（批4 项2，可选）：`{ closedReason?: string, conflicts?: Map<qid, {senderId}> }`。 */
export function groupAskSig(parsed, answerMap, state = {}) {
  const parts = [parsed.requestId, String(parsed.questions.length)];
  for (const q of parsed.questions) {
    const a = answerMap.get(q.id);
    parts.push(a ? `${q.id}:${a.senderId}:${a.at}:${a.answer}` : `${q.id}:-`);
  }
  const closedReason = state && typeof state.closedReason === 'string' ? state.closedReason.trim() : '';
  if (closedReason) parts.push(`closed:${closedReason}`);
  const conflicts = state && state.conflicts instanceof Map ? state.conflicts : null;
  if (conflicts) {
    for (const q of parsed.questions) {
      if (answerMap.get(q.id)) continue;
      const c = conflicts.get(q.id);
      if (c) parts.push(`conf:${q.id}:${c.senderId}`);
    }
  }
  return parts.join('|');
}

/** 装配问题卡 DOM（唯一装配实现）。
 *  - `deps.onAnswer(questionId, answer) => Promise<boolean>`（true = 已提交；false = 失败，卡回滚未答态）；
 *  - `deps.identityOf(senderId)` 答 `{name, avatarUrl}`（解析不到 ⇒ null，卡内省略答者头像，禁造值）；
 *  - `deps.closedReason`（批4 项2）：非空 ⇒ 卡失效/已送回只读态（无作答面 + 状态行）；
 *  - `deps.conflicts`（批4 项2）：Map<qid, {senderId}>，同题 409 先答先得冲突的未答位
 *    改显冲突提示 + 既有答者 chip（禁再给作答面）；
 *  - `deps.onEarlySend() => Promise<boolean>`（批4 项2）：「提前送回」入口（部分已答时可见）。 */
export function buildGroupAskCard(parsed, answerMap, deps = {}) {
  const box = document.createElement('div');
  box.className = 'option-box fm-group-ask';
  box.dataset.requestId = parsed.requestId;
  const identityOf = typeof deps.identityOf === 'function' ? deps.identityOf : () => null;
  const onAnswer = typeof deps.onAnswer === 'function' ? deps.onAnswer : null;
  const closedReason = typeof deps.closedReason === 'string' ? deps.closedReason.trim() : '';
  const closed = closedReason !== '';
  const conflicts = deps.conflicts instanceof Map ? deps.conflicts : null;
  if (closed) box.classList.add('is-closed');
  let answeredCount = 0;
  for (const q of parsed.questions) {
    const answered = answerMap.get(q.id);
    if (answered) answeredCount += 1;
    const conflict = (!closed && !answered && conflicts) ? conflicts.get(q.id) : null;
    box.appendChild(buildGroupAskQuestion(q, answered, identityOf, onAnswer, { closed, conflict }));
  }
  if (closed) {
    // 已送回（answered / early）与已失效（interrupted / closed / expired）分文案。
    const sent = closedReason === 'answered' || closedReason === 'early';
    box.appendChild(spanEl(
      'fm-group-ask-status',
      t(sent ? 'messages.groupAskClosedSent' : 'messages.groupAskClosedExpired'),
    ));
  } else if (answeredCount > 0 && answeredCount < parsed.questions.length && typeof deps.onEarlySend === 'function') {
    // 部分已答 ⇒ 允许提前送回（全题已答走自动送回；一题未答无可送内容）。
    const row = document.createElement('div');
    row.className = 'fm-group-ask-early';
    const earlyBtn = document.createElement('button');
    earlyBtn.type = 'button';
    earlyBtn.className = 'option-btn fm-group-ask-early-send';
    earlyBtn.textContent = t('messages.groupAskEarlySend');
    earlyBtn.addEventListener('click', async () => {
      if (earlyBtn.disabled) return;
      earlyBtn.disabled = true;
      let ok = false;
      try { ok = (await deps.onEarlySend()) !== false; } catch { ok = false; }
      if (!ok) earlyBtn.disabled = false; // 失败（帧拒绝/断线）⇒ 恢复可重试；成功由 closed 帧重组移除
    });
    row.appendChild(earlyBtn);
    box.appendChild(row);
  }
  return box;
}

function spanEl(cls, text) {
  const n = document.createElement('span');
  n.className = cls;
  n.textContent = text;
  return n;
}

/** 选项文字内容（label + 可选 description）——与 chat.js `fillOptionText` 同构的群卡
 *  版本（批2 #5768）。`wrapInSpan`：true ⇒ 文字包一层 `.option-text`（带预览的选项
 *  行，原会话同款）；false ⇒ 文字直接落在宿主按钮上。description = 模型生成的
 *  markdown ⇒ 共享渲染腿（`.option-desc md-body`），与提问正文同源。 */
function fillGroupOptionText(host, label, desc, wrapInSpan) {
  const target = wrapInSpan ? document.createElement('span') : host;
  if (wrapInSpan) target.className = 'option-text';
  target.appendChild(document.createTextNode(label));
  if (desc) {
    const d = document.createElement('div');
    d.className = 'option-desc md-body';
    setHtmlTree(d, renderMarkdownWithMath(desc, true));
    target.appendChild(d);
  }
  if (wrapInSpan) host.appendChild(target);
  return host;
}

/** 群卡选项的 aria-checked 就地同步（多选腿；与 chat.js `syncOptionAriaChecked` 同义）。 */
function syncGroupOptionAria(root) {
  root.querySelectorAll('.option-btn[aria-checked]').forEach((el) => {
    el.setAttribute('aria-checked', el.classList.contains('picked') ? 'true' : 'false');
  });
}

/** 作答文本显示归一：多选序列化为 JSON 数组串（与 bot 会话 answers 同款约定）⇒
 *  显示时解包按 locale 连接；其余原样。 */
function formatAnswerText(answer) {
  const raw = String(answer || '');
  try {
    const p = JSON.parse(raw);
    if (Array.isArray(p)) return p.map((x) => String(x)).filter(Boolean).join(t('messages.groupAskAnswerJoin'));
  } catch { /* 非数组串 = 原样 */ }
  return raw;
}

/** 答者 chip（头像 + 名字；解析不到 ⇒ null，禁造值）。已答行与冲突行共用。 */
function answererChipEl(identityOf, senderId) {
  const who = identityOf(senderId);
  if (!who || (!who.name && !who.avatarUrl)) return null;
  const chip = document.createElement('span');
  chip.className = 'fm-group-ask-answerer';
  if (who.avatarUrl) {
    chip.appendChild(createAvatarElement({ name: who.name || '', avatarUrl: who.avatarUrl }, 16));
  } else if (who.name) {
    chip.appendChild(spanEl('fm-group-ask-answerer-av', String(who.name).charAt(0).toUpperCase() || '?'));
  }
  if (who.name) chip.appendChild(spanEl('fm-group-ask-answerer-name', who.name));
  return chip;
}

/** 单题节点：已答 ⇒ 只读态（答案 + 答者 chip）；冲突 ⇒ 冲突提示 + 既有答者 chip；
 *  失效 ⇒ 只留题面；未答 ⇒ 选项/自由输入 + 提交键。 */
function buildGroupAskQuestion(q, answered, identityOf, onAnswer, opts = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'fm-group-ask-q';
  wrap.dataset.questionId = q.id;
  const head = document.createElement('div');
  head.className = 'option-q md-body';
  // 问题正文 = 模型/发送方 markdown 源 ⇒ 共享渲染腿（与主会话提问卡同源）。
  setHtmlTree(head, renderMarkdownWithMath(q.question || '', true));
  wrap.appendChild(head);

  if (answered) {
    wrap.classList.add('is-answered');
    const row = document.createElement('div');
    row.className = 'fm-group-ask-answer';
    row.appendChild(spanEl('fm-group-ask-answer-text', formatAnswerText(answered.answer)));
    const chip = answererChipEl(identityOf, answered.senderId);
    if (chip) row.appendChild(chip);
    wrap.appendChild(row);
    return wrap;
  }

  if (opts.closed) return wrap; // 卡已失效/已送回：未答题只留题面，不给作答面

  if (opts.conflict) {
    wrap.classList.add('is-conflict');
    const row = document.createElement('div');
    row.className = 'fm-group-ask-answer fm-group-ask-conflict';
    row.appendChild(spanEl('fm-group-ask-conflict-text', t('messages.groupAskConflict')));
    const chip = answererChipEl(identityOf, opts.conflict.senderId);
    if (chip) row.appendChild(chip);
    wrap.appendChild(row);
    return wrap;
  }

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'option-btn fm-group-ask-submit';
  submitBtn.textContent = t('messages.groupAskSubmit');
  submitBtn.disabled = true;
  let input = null;
  const picked = new Set();

  if (q.options.length) {
    const opts = document.createElement('div');
    opts.className = 'option-opts' + (q.multiple ? ' multi' : '');
    for (const opt of q.options) {
      const label = opt.label;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'option-btn';
      btn.dataset.label = label;
      // 批2（台账 #5768）：与原会话 askuser 选项卡同构 —— 预览节点（askMediaPreview
      // 单点；swatch/图/视频/媒体组，媒体组自带 stopPropagation + 画廊打开，不触发
      // 选项）先行，文字后置；多选带 `.option-check`；radio/checkbox 语义随形态。
      btn.setAttribute('role', q.multiple ? 'checkbox' : 'radio');
      btn.setAttribute('aria-checked', 'false');
      if (q.multiple) btn.appendChild(spanEl('option-check', ''));
      const pvNode = opt.preview ? buildAskPreviewNode(opt.preview) : null;
      if (pvNode) {
        btn.classList.add('has-preview');
        btn.appendChild(pvNode);
      }
      fillGroupOptionText(btn, label, opt.description || '', !!pvNode);
      btn.addEventListener('click', () => {
        if (q.multiple) {
          btn.classList.toggle('picked');
          syncGroupOptionAria(opts);
          if (btn.classList.contains('picked')) picked.add(label); else picked.delete(label);
          submitBtn.disabled = picked.size === 0;
        } else {
          opts.querySelectorAll('.option-btn.picked').forEach((b) => {
            b.classList.remove('picked');
            b.setAttribute('aria-checked', 'false');
          });
          btn.classList.add('picked');
          btn.setAttribute('aria-checked', 'true');
          picked.clear();
          picked.add(label);
          submitBtn.disabled = false;
        }
      });
      opts.appendChild(btn);
    }
    wrap.appendChild(opts);
  } else {
    // 无选项题 = 自由输入（单行 textarea；提交键随非空解禁）。
    input = document.createElement('textarea');
    input.className = 'option-custom-input fm-group-ask-input';
    input.rows = 2;
    input.placeholder = t('messages.groupAskFreeInput');
    input.addEventListener('input', () => { submitBtn.disabled = !input.value.trim(); });
    wrap.appendChild(input);
  }

  submitBtn.addEventListener('click', async () => {
    if (!onAnswer || submitBtn.disabled) return;
    const answer = q.options.length
      ? (q.multiple ? JSON.stringify([...picked]) : [...picked][0])
      : (input && input.value.trim());
    if (!answer) return;
    submitBtn.disabled = true;
    wrap.classList.add('is-pending');
    let ok = false;
    try { ok = (await onAnswer(q.id, answer)) === true; } catch { ok = false; }
    if (ok) return; // 已答态由聚合重组腿落（乐观暂挂 / 行到达同形幂等）
    // 失败（含 409 先答先得）：回滚未答态（409 的既有答者展示随后随到达行翻面）。
    wrap.classList.remove('is-pending');
    submitBtn.disabled = q.options.length ? picked.size === 0 : (!input || !input.value.trim());
  });

  const btnRow = document.createElement('div');
  btnRow.className = 'fm-group-ask-actions';
  btnRow.appendChild(submitBtn);
  wrap.appendChild(btnRow);
  return wrap;
}
