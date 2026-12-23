// botGroupReadonly.js — Bot 入群后原 1:1 会话的只读封条（方案 B，作者令 2026-12-22 改法）。
//
// 规范依据 = GBP-REQ-006「原会话只读与消息流桥」：Bot 在群里 active 后，其原会话
// （BotRecord.sessionId）**只关所有者直接输入**，入口与历史保持可见只读；本模块
// 是该只读态的**呈现面**（数据判据 = `bot.group`，服务端 GroupBotReconciler 唯一写）。
//
// 结构（作者令 2026-12-22 22:25「不要改变原有的输入框结构 就是在中间加东西跳转
// 就行 可以把原有的样式封住不让交互」—— 覆写方案 A 的「输入族隐藏 + 整块换卡」）：
//   · #input-bar 加 `is-bot-group-readonly` 类 ⇒ 输入族**结构原样、按钮照常显示**
//     （作者 2026-12-23 03:32 令「两边的按钮怎么没了 语音气泡发送按钮这些 终止是
//     肯定可以点的」覆写 23:35 全隐方案）：合成腿（光球 / 附件 / 发送）原样显示、
//     仅 pointer-events:none 封死；中断腿（终止 #stop-btn / 跳过 #skip-freeze-btn）
//     **不封、可点**；只把 textarea（含占位文字）visibility:hidden —— 23:35
//     「这好像有点重叠」：文字留在封条下会透出与胶囊相叠；chips / 附件预览等其余
//     子件不藏，交互由封条吃指针封死；textarea `disabled` 双保险（disabled 元素
//     不收键盘事件，Enter/粘贴/组字全链路到不了发送判定）；类摘除即整体恢复
//     （卸载腿）。
//   · #input-wrap 内叠一枚绝对定位封条 `.bot-group-readonly-seal`（inset:0）：
//     拦下输入框区全部指针，中间浮一枚可点跳转胶囊 `.bot-group-readonly-bar`
//     （Users 图标圆 + 「{Bot名} 在「{群名}」待命」+「此会话已只读 · 点按前往群里
//     @ 它」+ 绿圆箭头）；群名 = groupLabelOf（会话镜像群行 → 服务端绑定 title →
//     「群聊」占位，🔴 禁回落裸 grp-<uuid>，作者 2026-12-23 20:16 报障批）；
//     点按 ⇒ 预填群窗草稿「@{Bot名} 」后动态 import
//     messages.openConversation 跳到对应群（与 handoffCards 同一动态缝，禁静态环；
//     @ 结构化组装仍由发送腿 groupMentionRefsOf 解析正文，这里只写正文不造第二套）。
//
// 同步契约：`syncBotGroupReadonlyChrome(botMatch|null)` 幂等，由 botMode
// `syncMainSessionChrome` 每拍调用（会话切换 / Bot 缓存刷新都会经过）；
// botMatch=null ⇒ 整体卸载（出群恢复输入，GBP-SCN-016）。

import { t } from '../i18n.js';
import { createIconsIn } from '../utils.js';
import { getDraft, setDraft, draftKeyForConv } from '../input/draftStore.js';
// 群名解析器单源（群域唯一属主 friendGroups）：groupTitleOf = 群行 title 缺席/空白
// ⇒ 既有占位 t('messages.groupUntitled')（「群聊」）。静态引用零环：friendGroups
// 的 import 图不达 messages/botMode/chat-botGroupReadonly（2026-12-23 逐边实测）。
import { groupTitleOf } from '../friendGroups.js';

/** @type {HTMLElement|null} 只读封条（#input-wrap 内绝对定位覆盖层）。 */
let sealEl = null;
/** @type {HTMLButtonElement | null} 封条内的跳转胶囊。 */
let barEl = null;
/** @type {{conversationId: string, title: string, botName: string}|null}
 *  当前跳转目标（每次 sync 刷新；点击腿读它，禁用建条时的陈旧闭包值）。 */
let currentBridge = null;
/** @type {boolean} #input.disabled 的属主标记（卸载时恢复 false；他腿写 true 不背锅）。 */
let ownsInputDisabled = false;

// 会话镜像读缝（群名腿）：conversationSnapshot() = messages.js 会话镜像的只读快照
// （群行形状 = friendsApi.normalizeGroupRow 单源：kind:'group' + conversationId +
// title）。🔴 禁静态 import messages —— 环（messages → botMode → 本模块）；本模块
// 点按腿早已用同一动态缝（openConversation），此处沿用。镜像到达拍晚于首拍同步也
// 可能 ⇒ 到达时封条在场即重绘一次（晚到补脸，幂等）。
let convSnapshot = null;
import('../messages.js').then((m) => {
  convSnapshot = typeof m.conversationSnapshot === 'function' ? m.conversationSnapshot : null;
  paintStandingByLabel();
}).catch(() => { /* 镜像缺席不致命：落绑定 title / 既有占位 */ });

/** 待命胶囊首行重绘（sync 腿 + 镜像晚到腿共用；幂等）。
 *  镜像晚到自愈（单发、有界）：启动竞态下封条首绘可能先于会话镜像落位
 *  （2026-12-23 探针实测：legacy root + 默认 Bot 在 boot 即 engage ⇒ 首绘恒落
 *  占位「群聊」，镜像数拍之后才到）。占位读数在场时安排最多 3 次 1.5s 单发
 *  重查（镜像腿/绑定 title 一旦可读即翻正并清闸；卸载清闸；禁常驻轮询）。 */
let labelRecheckTimer = 0;
let labelRechecksLeft = 0;
function paintStandingByLabel() {
  if (!barEl || !currentBridge) return;
  const t1 = barEl.querySelector('.bgr-t1');
  const resolved = groupLabelOf(currentBridge);
  if (t1) {
    t1.textContent = t('messages.botGroupStandingBy', { bot: currentBridge.botName, group: resolved.text });
    barEl.setAttribute('aria-label', t1.textContent);
  } else {
    barEl.setAttribute('aria-label', t('messages.botGroupReadonlyHint'));
  }
  if (labelRecheckTimer) { clearTimeout(labelRecheckTimer); labelRecheckTimer = 0; }
  if (!resolved.settled && labelRechecksLeft > 0) {
    labelRechecksLeft -= 1;
    labelRecheckTimer = setTimeout(() => {
      labelRecheckTimer = 0;
      if (sealEl && sealEl.isConnected) paintStandingByLabel();
    }, 1500);
  }
}

/** 群名取值（作者报障 2026-12-23 20:16「胶囊显示 grp-<uuid> 裸代码」）。
 *  取值三腿有序，返回 `{text, settled}`（settled = 读数已到终值，无需自愈重查）：
 *  · ① 会话镜像群行（kind:'group' 且 conversationId 同值）⇒ groupTitleOf(row)
 *    —— 活名单真源（群改名即跟），title 空白落 groupTitleOf 既有占位；settled。
 *  · ② 镜像未达 / 无此行 ⇒ 服务端绑定 title（bot.group.title，服务端
 *    GroupBotReconciler 唯一写）非空时直用；settled（绑定时刻的群名真值）。
 *  · ③ 两者皆空 ⇒ 既有占位 t('messages.groupUntitled')（「群聊」）——与群域
 *    所有「拿不到群名」的兜底同口径；**未 settled**（镜像晚到可改善 ⇒ 自愈重查）。
 *  🔴 禁回落裸 conversationId（grp-<uuid> 是代码不是名字——本批修的正是它）。 */
function groupLabelOf(bridge) {
  const cid = String(bridge.conversationId);
  const row = convSnapshot
    ? convSnapshot().find((c) => c && c.kind === 'group' && String(c.conversationId) === cid)
    : null;
  if (row) return { text: groupTitleOf(row), settled: true };
  const bound = String(bridge.title || '').trim();
  if (bound) return { text: bound, settled: true };
  return { text: t('messages.groupUntitled'), settled: false };
}

/** 只读关闸是否在场（main/freeze.js 解冻腿的让位判据：解冻**不得**把只读禁用的
 *  输入件重新放开——同族先例 = 冻结对 clientReadOnly 的让位，本文件同一条纪律）。 */
export function isBotGroupReadonlyEngaged() {
  return !!(sealEl && sealEl.isConnected);
}

/** Bot 的群绑定（`bot.group`：服务端 BotGroupInfo 归一）；无绑定 ⇒ null。 */
function bridgeOf(bot) {
  const g = bot && bot.group;
  if (!g || !g.conversationId) return null;
  return {
    conversationId: String(g.conversationId),
    title: String(g.title || ''),
    botName: String(bot.name || ''),
  };
}

function buildIcon(name, cls) {
  const i = document.createElement('i');
  i.setAttribute('data-lucide', name);
  if (cls) i.className = cls;
  return i;
}

/** 卸载（幂等）：摘封条、恢复输入族指针（类摘除即恢复）、归还 #input.disabled。
 *  群名自愈重查（若在等）一并清闸（封条没了就没有「待命」读数可言）。 */
export function unmountBotGroupReadonly() {
  if (labelRecheckTimer) { clearTimeout(labelRecheckTimer); labelRecheckTimer = 0; }
  labelRechecksLeft = 0;
  if (sealEl) { sealEl.remove(); sealEl = null; }
  barEl = null;
  currentBridge = null;
  const bar = document.getElementById('input-bar');
  if (bar) bar.classList.remove('is-bot-group-readonly');
  if (ownsInputDisabled) {
    const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
    if (input) input.disabled = false;
    ownsInputDisabled = false;
  }
}

/**
 * 同步只读封条 chrome（幂等；botMatch=null = 卸载）。
 * @param {any} botMatch 当前主窗活跃会话的 Bot 档案（syncMainSessionChrome 判定）
 */
export function syncBotGroupReadonlyChrome(botMatch) {
  const bar = document.getElementById('input-bar');
  if (!bar) return;
  const bridge = botMatch ? bridgeOf(botMatch) : null;
  if (!bridge) {
    if (sealEl || barEl || bar.classList.contains('is-bot-group-readonly')) unmountBotGroupReadonly();
    return;
  }
  const wrap = bar.querySelector('#input-wrap');
  if (!wrap) return;

  // 输入族关闸（GBP-SCN-014「直接输入被禁用」）：控件指针封死（CSS，样式零改动）
  // + input.disabled 双保险——disabled 元素不收键盘事件，Enter/粘贴/组字全链路
  // 到不了发送判定。
  // 🔴 强制认领（ownsInputDisabled 恒 true）：冻结引擎（main/freeze.js）解冻腿会清
  // #input.disabled——认领后由 freeze 让位（isBotGroupReadonlyEngaged 判据）+ 本属主
  // 标记卸载时归还，两条所有权路径各自闭合，禁竞态抹闸。
  const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
  if (input && !input.disabled) { input.disabled = true; }
  ownsInputDisabled = true;
  bar.classList.add('is-bot-group-readonly');
  currentBridge = bridge;

  if (!sealEl || !sealEl.isConnected) {
    sealEl = document.createElement('div');
    sealEl.className = 'bot-group-readonly-seal';

    // 跳转胶囊（封条中间唯一可点件；点按 = 预填 @ 后跳群 —— 动态 import 防静态环）。
    barEl = document.createElement('button');
    barEl.type = 'button';
    barEl.className = 'bot-group-readonly-bar';
    barEl.addEventListener('click', () => {
      const target = currentBridge;
      if (!target) return;
      // 群窗草稿预填「@{Bot名} 」（作者令 2026-12-22：跳转**带上 @**）：draftStore
      // 单点写，openConversation 开窗腿自动恢复（messages.js getDraft → setComposerText）；
      // mentions 结构化组装仍走发送腿 groupMentionRefsOf 的正文解析 —— 这里只写正文。
      const key = draftKeyForConv(target.conversationId);
      const existing = (getDraft(key) || '').replace(/^\s+/, '');
      setDraft(key, existing ? '@' + target.botName + ' ' + existing : '@' + target.botName + ' ');
      void import('../messages.js')
        .then((m) => m.openConversation(target.conversationId, null))
        .catch((err) => console.debug('[botGroupReadonly] open group failed', err && err.message));
    });
    const ic = document.createElement('span');
    ic.className = 'bgr-ic';
    ic.appendChild(buildIcon('users'));
    const tx = document.createElement('span');
    tx.className = 'bgr-tx';
    const t1 = document.createElement('span');
    t1.className = 'bgr-t1';
    const t2 = document.createElement('span');
    t2.className = 'bgr-t2';
    tx.append(t1, t2);
    const go = document.createElement('span');
    go.className = 'bgr-go';
    go.appendChild(buildIcon('arrow-right'));
    barEl.append(ic, tx, go);
    sealEl.appendChild(barEl);
    wrap.appendChild(sealEl);
    createIconsIn(sealEl);
    // 群名自愈预算：只在**建条**时补满（3 次 1.5s 单发重查，见 paintStandingByLabel）
    // —— 既有封条的 sync 重绘不重置（禁把有界自愈变成常驻轮询）。
    labelRechecksLeft = 3;
  }
  const t2 = barEl.querySelector('.bgr-t2');
  if (t2) t2.textContent = t('messages.botGroupReadonlyHint');
  paintStandingByLabel();
}
