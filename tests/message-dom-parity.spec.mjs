// tests/message-dom-parity.spec.mjs — 四窗消息 DOM 同构对照（统一批 2026-12-14 ·
// 作者令「好友/群聊/设备会话的消息显示完全统一到 bot 会话，一套渲染，不留第二套框架」）。
//
// 作者令判据（本文件是其可执行形态）：**同一份消息数据**分别灌进 bot / 好友 / 群聊 /
// 设备四个会话，消息 DOM 结构一致，差异只允许出现在**适配层标记的节点**。
//
// 驱动面：真 web 树 + WS 帧桩（tests/_chat-face-harness.mjs，零宿主实例依赖，
// 不碰 :6138 / :8080 / :8097）。四条腿全部走**真生产渲染器**：
//   · bot 窗   = js/chat.js `renderUserBubble`（live 用户行）与
//                `appendAiText` + `finishAi`（AI 终态 md 行）；
//   · 好友/群/设备 = js/messages.js `bubbleEl`（真渲染验收锚点，export 面）。
//
// 对照面 = 「消息内容链」（chainOf）：按 DOM 序抽取 [引用复合盒?] → 气泡（含正文）→
// 附件卡区（data-nf-attach-area），**跨行拼接**——bot 附件是独立卡排（renderUserBubble
// 文本行 + buildUserMediaRow 卡行两排），fm 三面单行泡+卡区；链拼接后两侧同为
// [bubble, attArea]。footer 不进对照 —— footer 的**基座**（chatItem.messageFooter
// = .duration-badge）已同源，其构成（徽章 / 动作 / 回执 chip / 时间档）是适配层
// 语义面（身份头、送达回执、转发、下载键），由 sendState/fmFooterSpec 按 conv 语义给。
//
// 归一化（管线顺序敏感，勿倒置）：
//   ① stripSemantic 在**剥类之前**跑（canon 先剥类就认不出包裹层了）：
//      · 语义件节点（SEMANTIC_NODE_CLASSES）整节点豁免；
//      · 正文包裹层（fm-msg-text / fm-msg-md 全员命中）= 标记透明 —— bot 正文直接在
//        泡内，fm 包一层文本节点；
//      · 卡状态壳（fm-att / fm-att-<state>[-media] **全员命中**才剥）= 标记透明 ——
//        卡面本体 = popArtifacts 卡语言；文件卡的 fm-att* 加在卡根本体上（file-card
//        在场 ⇒ 不满足全员命中）⇒ 不剥，卡根两侧同为 file-card。
//   ② unwrapTextWrappers 消费包裹层：有元素子级 ⇒ 原地展开；纯文本叶 ⇒ 保 t/x 的
//      裸叶（bot 类名正文 div 与 fm 正文包裹层归一成同一枚无标记 div）。
//   ③ canon 收尾：剥适配层标记类（ADAPTER_MARKERS 登记面 —— 每个标记在最终报告的
//      适配层清单里有名有姓）、剥方向/归属方词汇（DIR_TOKENS —— chat.css `.row.*`
//      同块单源的窗口词）、剥数据钩子 dataset（DATASET_DROP）。
// 对照深度：文本 / md+代码块 / 文件卡 = 全深；图片卡 = 卡根两层（媒体字节腿
// （水合/失败占位）是运行态，不属渲染框架）。
//
// Run: node tests/message-dom-parity.spec.mjs            （退出码 0 = 全绿）
//      node tests/message-dom-parity.spec.mjs --json     （机器可读读数）
//      node tests/message-dom-parity.spec.mjs --debug    （失败腿打印两侧链 sig）

import { chromium } from 'playwright';
import { bootChat } from './_chat-face-harness.mjs';

const JSON_OUT = process.argv.includes('--json');
const DEBUG = process.argv.includes('--debug');
let checks = 0;
let failures = 0;
const rows = [];
const ok = (name, cond, extra = '') => {
  checks++;
  if (!cond) failures++;
  rows.push({ name, pass: !!cond, extra });
  if (!JSON_OUT) console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' : ''}${extra}`);
};

/** 适配层标记类（允许两窗不同的全部类名；语义件节点整节点豁免）。 */
const ADAPTER_MARKERS = new Set([
  // 行/泡/正文标记（QA 与行为寻址钩子；视觉全在共享族）
  'fm-msg', 'fm-msg-bubble', 'fm-msg-text', 'fm-msg-md', 'fm-msg-atts', 'fm-msg-has-avatar',
  // 进场动画类（chat.js:683/1082 —— motionEnabled 条件态，动画态不是结构）
  'nf-pop',
  // footer 标记（基座 = chatItem.messageFooter 共享；标记只作寻址/移动端热区钩子）
  'fm-msg-meta', 'fm-msg-time', 'fm-msg-divider', 'fm-msg-actions', 'fm-msg-act',
  // 语义件：回执 chip / 徽章 / 群发送者名头像 / 设备挂件（整节点豁免）
  'fm-msg-device-receipt', 'fm-msg-agent-badge', 'fm-msg-agent-bot', 'fm-msg-forwarded-badge',
  'fm-msg-sender', 'fm-msg-avatar', 'chat-avatar-clickable', 'agent-row',
  'fm-att-device-path', 'fm-att-device-status', 'fm-att-device-progress',
  // 卡标记（卡面本体 = popArtifacts 卡语言；fm-att* 只作状态位与 QA 钩子）
  'fm-att', 'fm-att-ready', 'fm-att-expired', 'fm-att-uploading', 'fm-att-unreadable',
  'fm-att-device', 'fm-att-media', 'fm-att-stack', 'fm-att-previewable',
  // fm 引用块钩子（视觉类 msg-quote-block 族共享；fm-* 只作跳转/可用性钩子）
  'fm-quote-block', 'fm-quote-text', 'fm-quote-note',
]);
/** 方向/归属方词汇（chat.css `.row.*` 同块单源的窗口词）。 */
const DIR_TOKENS = new Set(['out', 'in', 'user', 'ai', 'ours', 'theirs', 'peer']);
/** 媒体字节腿运行态类（attachMediaBytes 在飞/水合标记，messages.js:4392）——运行态不是
 *  渲染框架（spec 头注「媒体字节腿是运行态」的类面；bot 腿 src 直挂不经该腿）。 */
const RUNTIME_STATE_CLASSES = new Set(['is-loading', 'is-switching']);
/** 数据钩子 dataset（QA/行为寻址，非结构）。 */
const DATASET_DROP = new Set([
  'messageId', 'msgId', 'attState', 'attId', 'attIds', 'attCount', 'body', 'createdAt',
  'attachments', 'origin', 'senderBot', 'senderId', 'bubbleSide', 'sendPhase',
  'deliveryState', 'receiptState', 'receiptTotal', 'receiptCount',
  'quoteJump', 'quoteJumpSource', 'refMessageId', 'refConversationId', 'nfMidTurn',
  // bot live 流式运行态钩子（appendAiText/finishAi 的零输出/流式标记，非结构）
  'nfZeroRow', 'nfZeroOutput',
]);
/** 语义件节点（适配层独有，整节点豁免）：类集合命中任一即剥。 */
const SEMANTIC_NODE_CLASSES = new Set([
  'fm-msg-sender', 'fm-msg-avatar', 'chat-avatar-clickable', 'bot-identity-pill',
  'fm-msg-device-receipt', 'fm-msg-agent-badge', 'fm-msg-agent-bot', 'fm-msg-forwarded-badge',
  'fm-att-device-path', 'fm-att-device-status', 'fm-att-device-progress',
  // 媒体面角动作键（槽位类 pop-media-canvas，**两侧同剥**）：槽位/形/hover 零漂移，
  // 动作语义两侧同 = Canvas 前向（附件卡角键统一批 2026-12-14 作者裁定「统一成在
  // Canvas 打开」——同工厂 canvasCornerButton）；fm 下载键已下移行 footer（与 bot
  // 单件媒体行 footer 下载键同位），fm-att-dl 整节点剥（含其 svg 字形）。
  'pop-media-canvas',
  'fm-att-dl',
]);

function canon(node) {
  const cls = String(node.c || '').split(/\s+/).filter(Boolean)
    .filter((t) => !ADAPTER_MARKERS.has(t) && !DIR_TOKENS.has(t) && !RUNTIME_STATE_CLASSES.has(t));
  const ds = Object.keys(node.ds || {}).filter((k) => !DATASET_DROP.has(k)).sort();
  return { t: node.t, c: cls.sort(), d: ds, x: node.x || '', k: (node.k || []).map(canon) };
}

/**
 * ① 语义件剥除 + 适配层包裹透明化 —— 在剥类**之前**跑（canon 先剥类就认不出包裹层：
 * fm-msg-text 等标记类被剥后包裹层伪装成无类 div）。返回仍带原始类/dataset 的树。
 */
function stripSemantic(node) {
  const rawCls = String(node.c || '').split(/\s+/).filter(Boolean);
  if (rawCls.some((t) => SEMANTIC_NODE_CLASSES.has(t))) return null;
  const kids = (node.k || []).map(stripSemantic).filter(Boolean);
  // 正文包裹层（fm-msg-text / fm-msg-md）= 标记透明：bot 正文直接在泡内，fm 包一层
  // 文本节点 —— 剥壳后两侧正文子树同构（纯文本叶保 t/x，见 unwrapTextWrappers）。
  const isTextWrap = node.t === 'div' && rawCls.length > 0
    && rawCls.every((t) => t === 'fm-msg-text' || t === 'fm-msg-md');
  // 卡状态壳（fm-att / fm-att-<state>[-media] **全员命中**才剥）= 标记透明：卡面本体
  // = popArtifacts 卡语言，fm 卡外壳只作状态位与 QA 钩子（bot 卡根直接是 pop 组件）。
  // 文件卡的 fm-att* 加在卡根本体上（file-card 在场）⇒ 不满足全员命中 ⇒ 不剥。
  const isAttShell = node.t === 'div' && rawCls.length > 0
    && rawCls.every((t) => t === 'fm-att' || /^fm-att-[a-z-]+$/.test(t));
  if (isTextWrap || isAttShell) return { __unwrap: true, t: node.t, x: node.x || '', k: kids };
  return { ...node, k: kids };
}

/** ② 消费 __unwrap 标记：有元素子级 ⇒ 原地展开；纯文本叶 ⇒ 保 t/x 的裸叶。 */
function unwrapTextWrappers(node) {
  if (!node || !node.k) return node;
  const out = [];
  for (const c of node.k) {
    if (c && c.__unwrap) {
      if (c.k.length) out.push(...c.k.map(unwrapTextWrappers));
      else out.push({ t: c.t, c: [], ds: {}, x: c.x, k: [] });
    } else out.push(unwrapTextWrappers(c));
  }
  return { ...node, k: out };
}

/** ③ 收尾归一。 */
const sig = (n) => JSON.stringify(canon(unwrapTextWrappers(stripSemantic(n))));

/** 消息内容链抽取：按行序（跨行拼接）收集 [引用复合盒] → 气泡 → 卡区（卡根两层或全深）。 */
function chainOf(rowNodes, { cardDepth = Infinity } = {}) {
  const chain = [];
  const walk = (n) => {
    const cls = String(n.c || '').split(/\s+/).filter(Boolean);
    const ds = n.ds || {};
    if (cls.includes('fm-msg-sender') || cls.includes('fm-msg-avatar')) return; // author 槽
    if (ds.nfBubble) { chain.push({ kind: 'bubble', node: n }); return; }
    if (ds.nfAttachArea) { chain.push({ kind: 'attArea', node: n }); return; }
    if (cls.includes('msg-quote-composite') || (cls.includes('msg-quote-block') && !ds.nfBubble)) {
      chain.push({ kind: 'quote', node: n });
      return;
    }
    for (const c of n.k || []) walk(c);
  };
  for (const r of rowNodes) walk(r);
  return chain.map((e) => {
    if (e.kind !== 'attArea') return e;
    // 卡区**先归一（壳透明化）再限深**：fm-att 状态壳是标记透明层，不占深度档 ——
    // 否则 fm 卡根被推深一层、两侧卡根错层可比（bot 卡根恒在深度 1）。
    const stripped = unwrapTextWrappers(stripSemantic(e.node));
    return { kind: e.kind, node: limitDepth(stripped, cardDepth) };
  });
}

/** 限深（raw 形状：字段 = t/c/ds/x/k，与 dump/strip 管线同形；stub 落 dataset）。 */
function limitDepth(node, maxDepth, depth = 0) {
  if (depth >= maxDepth) return { t: node.t, c: node.c, ds: {}, x: '', k: [] };
  return { t: node.t, c: node.c, ds: node.ds || {}, x: node.x || '', k: (node.k || []).map((c) => limitDepth(c, maxDepth, depth + 1)) };
}

/** 链 sig：跨行拼接后的逐环节 sig 串（对照面唯一形态）。 */
const sigChain = (rowNodes, cardDepth = Infinity) =>
  JSON.stringify(chainOf(rowNodes, { cardDepth }).map((e) => `${e.kind}=${sig(e.node)}`));

/** 链对照（--debug 失败时打印两侧链）。 */
const chainEq = (label, aRows, bRows, cardDepth = Infinity) => {
  const a = sigChain(aRows, cardDepth);
  const bb = sigChain(bRows, cardDepth);
  if (a !== bb && DEBUG) {
    console.log(`\n##### ${label} DIFF #####\n===== A =====\n${a}\n===== B =====\n${bb}`);
  }
  return a === bb;
};

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

try {
  await bootChat(page);

  const data = await page.evaluate(async () => {
    const out = { errors: [] };
    const msgMod = await import('/js/messages.js');
    const chatMod = await import('/js/chat.js');
    const chatEl = document.getElementById('chat');
    const T = 1765000000000;

    const convFriend = { conversationId: 'c-parity-friend', friend: { userId: 'peer-1', name: '阿友' } };
    const convGroup = { conversationId: 'c-parity-group', kind: 'group', name: '对照群' };
    const convDevice = { conversationId: 'dev:parity-device', kind: 'device', name: 'KAI' };

    const grab = (fn) => {
      const before = [...chatEl.children];
      fn();
      const after = [...chatEl.children];
      const fresh = after.slice(before.length);
      const dump = (el) => ({
        t: el.tagName.toLowerCase(),
        c: typeof el.className === 'string' ? el.className : '',
        ds: { ...(el.dataset || {}) },
        x: el.childElementCount === 0 ? (el.textContent || '').trim().slice(0, 40) : '',
        k: [...el.children].map(dump),
      });
      const rows = fresh.map(dump);
      fresh.forEach((n) => n.remove()); // 不污染下一腿
      return rows;
    };

    const dumpRow = (el) => ({
      t: el.tagName.toLowerCase(),
      c: typeof el.className === 'string' ? el.className : '',
      ds: { ...(el.dataset || {}) },
      x: el.childElementCount === 0 ? (el.textContent || '').trim().slice(0, 40) : '',
      k: [...el.children].map(dumpRow),
    });
    const fmRow = (m, conv) => [dumpRow(msgMod.bubbleEl(m, conv))];

    const MD_TEXT = '# 统一对照标题\n\n正文段落，同一份数据灌四窗。\n\n```js\nconst alpha = 1;\n```\n\n| 列甲 | 列乙 |\n|---|---|\n| 1 | 2 |';

    // ── bot 腿（真 live 渲染器）───────────────────────────────────────────
    const botText = grab(() => chatMod.renderUserBubble('统一对照文本，同一份数据。', [], T, { msgId: 'p-bot-text' }));
    const botFile = grab(() => chatMod.renderUserBubble('收到文件，同一份数据。', [{ type: 'file', name: 'parity-report.pdf', path: '/tmp/parity-report.pdf', size: 2048 }], T + 1000, { msgId: 'p-bot-file' }));
    const botImage = grab(() => chatMod.renderUserBubble('看这张图，同一份数据。', [{ type: 'image', name: 'parity.png', path: '/tmp/parity.png', size: 4096 }], T + 2000, { msgId: 'p-bot-image' }));
    let botMd = [];
    try {
      botMd = grab(() => { chatMod.appendAiText(MD_TEXT, null); chatMod.finishAi(1234, 'parity-model'); });
    } catch (e) { out.errors.push('botMd: ' + String(e)); }

    // ── fm 三面腿（bubbleEl = 真渲染验收锚点）────────────────────────────
    // 附件 fixture 状态对等：ready（有 id）= bot 侧带 path 的可取字节态；device 完成
    // 态 = 设备传输完成（状态面已统一上 footer 回执 / 路径挂件，卡上不再出第二处）。
    const friendText = fmRow({ id: 'p-fm-text', body: '统一对照文本，同一份数据。', createdAt: T, ours: true }, convFriend);
    const groupText = fmRow({ id: 'p-gr-text', body: '统一对照文本，同一份数据。', createdAt: T, ours: false, senderId: 'peer-9' }, convGroup);
    const deviceText = fmRow({ id: 'p-dev-text', body: '统一对照文本，同一份数据。', createdAt: T, ours: true }, convDevice);

    const friendMd = fmRow({ id: 'p-fm-md', body: MD_TEXT, createdAt: T + 500, ours: true }, convFriend);
    const groupMd = fmRow({ id: 'p-gr-md', body: MD_TEXT, createdAt: T + 500, ours: false, senderId: 'peer-9' }, convGroup);
    const deviceMd = fmRow({ id: 'p-dev-md', body: MD_TEXT, createdAt: T + 500, ours: true }, convDevice);

    const friendFile = fmRow({ id: 'p-fm-file', body: '收到文件，同一份数据。', createdAt: T + 1000, ours: true, attachments: [{ id: 'att-1', state: 'ready', name: 'parity-report.pdf', size: 2048 }] }, convFriend);
    const groupFile = fmRow({ id: 'p-gr-file', body: '收到文件，同一份数据。', createdAt: T + 1000, ours: false, senderId: 'peer-9', attachments: [{ id: 'att-2', state: 'ready', name: 'parity-report.pdf', size: 2048 }] }, convGroup);
    const deviceFile = fmRow({ id: 'p-dev-file', body: '收到文件，同一份数据。', createdAt: T + 1000, ours: true, attachments: [{ id: 'att-3', state: 'device', name: 'parity-report.pdf', size: 2048, deviceStatus: 'completed', deviceSavedPath: 'C:\\parity\\parity-report.pdf' }] }, convDevice);

    const friendImage = fmRow({ id: 'p-fm-img', body: '看这张图，同一份数据。', createdAt: T + 2000, ours: true, attachments: [{ id: 'att-4', state: 'ready', name: 'parity.png', size: 4096 }] }, convFriend);
    const groupImage = fmRow({ id: 'p-gr-img', body: '看这张图，同一份数据。', createdAt: T + 2000, ours: false, senderId: 'peer-9', attachments: [{ id: 'att-5', state: 'ready', name: 'parity.png', size: 4096 }] }, convGroup);
    const deviceImage = fmRow({ id: 'p-dev-img', body: '看这张图，同一份数据。', createdAt: T + 2000, ours: true, attachments: [{ id: 'att-6', state: 'device', name: 'parity.png', size: 4096, deviceStatus: 'completed', deviceSavedPath: 'C:\\parity\\parity.png' }] }, convDevice);

    return {
      errors: out.errors,
      botText, botFile, botImage, botMd,
      friendText, groupText, deviceText,
      friendMd, groupMd, deviceMd,
      friendFile, groupFile, deviceFile,
      friendImage, groupImage, deviceImage,
    };
  });

  // PAR1 文本消息：四窗内容链同构
  ok('PAR1 文本消息：bot/好友/群聊/设备 气泡正文链同构',
    data.botText.length === 1 && data.friendText.length === 1 && data.groupText.length === 1 && data.deviceText.length === 1
    && chainEq('PAR1 bot↔friend', data.botText, data.friendText)
    && chainEq('PAR1 friend↔group', data.friendText, data.groupText)
    && chainEq('PAR1 friend↔device', data.friendText, data.deviceText),
    `len bot=${data.botText.length} friend=${data.friendText.length} group=${data.groupText.length} device=${data.deviceText.length}`);

  // PAR2 md+代码块：bot AI 终态行 vs 三面 md 腿（同一 renderMarkdown 管线）
  ok('PAR2 md+代码块：bot AI 行与好友/群/设备 md 腿正文链同构',
    data.botMd.length === 1 && data.friendMd.length === 1
    && chainEq('PAR2 bot↔friend', data.botMd, data.friendMd)
    && chainEq('PAR2 friend↔group', data.friendMd, data.groupMd)
    && chainEq('PAR2 friend↔device', data.friendMd, data.deviceMd),
    data.errors.join('; ') || `len bot=${data.botMd.length} friend=${data.friendMd.length}`);

  // PAR3 文件附件：bot（文本行+媒体卡行两排）与三面（单行泡+卡区）内容链同构（全深，含 fc-sub）
  ok('PAR3 文件附件：bot 两排链 ≡ 好友/群/设备 单行链（卡语言同一份，设备完成态不再上卡）',
    data.botFile.length >= 1 && data.friendFile.length === 1
    && chainEq('PAR3 bot↔friend', data.botFile, data.friendFile)
    && chainEq('PAR3 friend↔group', data.friendFile, data.groupFile)
    && chainEq('PAR3 friend↔device', data.friendFile, data.deviceFile),
    `botRows=${data.botFile.length}`);

  // PAR4 图片附件：卡根两层同构（媒体字节腿运行态不进对照）
  ok('PAR4 图片附件：bot 与好友/群/设备 卡区卡根同构（pop-media-flat 同一族）',
    data.botImage.length >= 1 && data.friendImage.length === 1
    && chainEq('PAR4 bot↔friend', data.botImage, data.friendImage, 2)
    && chainEq('PAR4 friend↔group', data.friendImage, data.groupImage, 2)
    && chainEq('PAR4 friend↔device', data.friendImage, data.deviceImage, 2),
    `botRows=${data.botImage.length}`);

  // PAR5 设备完成态文件卡：fc-sub 不再出现「已送达」状态字（统一到 bot 卡 = [类型 · 大小]）
  const deviceFileRaw = JSON.stringify(data.deviceFile);
  ok('PAR5 设备完成态文件卡 sub 无状态字（[类型 · 大小] = bot 同款）',
    !deviceFileRaw.includes('已送达') && !deviceFileRaw.includes('已保存'),
    '');

  if (pageErrors.length) ok('页面零 pageerror', false, pageErrors.join(' | ').slice(0, 300));
  else ok('页面零 pageerror', true);

  if (data.errors && data.errors.length) {
    for (const e of data.errors) ok('腿内零异常', false, e);
  } else {
    ok('腿内零异常', true);
  }
} finally {
  await b.close();
}

if (JSON_OUT) console.log(JSON.stringify({ checks, failures, rows }, null, 2));
console.log(`\n${checks - failures}/${checks} PASS`);
process.exit(failures ? 1 : 0);
