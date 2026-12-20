// botGroupReadonly.js — Bot 入群后原 1:1 会话的只读跳转条（方案 A，2026-12-20 追加范围）。
//
// 规范依据 = GBP-REQ-006「原会话只读与消息流桥」：Bot 在群里 active 后，其原会话
// （BotRecord.sessionId）**只关所有者直接输入**，入口与历史保持可见只读；本模块
// 是该只读态的**呈现面**（数据判据 = `bot.group`，服务端 GroupBotReconciler 唯一写）。
//
// 结构（方案 A 样稿 option-a-readonly-jump.html）：
//   · #input-bar 加 `is-bot-group-readonly` 类 ⇒ CSS 隐藏输入族（光球 / #input-wrap /
//     skip / 附件 / 发送 / 停止），chips 行与既有胶囊（顶栏 pill 等）零改动；
//   · 条内挂只读跳转条 `.bot-group-readonly-bar`：Users 图标圆 +
//     「{Bot名} 在「{群名}」待命」+「此会话已只读 · 点按前往群里 @ 它」+ 28px 绿圆箭头，
//     整条可点 ⇒ 动态 import messages.openConversation 跳到对应群（与 handoffCards
//     同一动态缝，禁静态环）；
//   · 条上方系统卡 `.bot-group-readonly-card`：「{Bot名} 已加入群聊，此会话转为只读」。
//
// 同步契约：`syncBotGroupReadonlyChrome(botMatch|null)` 幂等，由 botMode
// `syncMainSessionChrome` 每拍调用（会话切换 / Bot 缓存刷新都会经过）；
// botMatch=null ⇒ 整体卸载（出群恢复输入，GBP-SCN-016）。

import { t } from '../i18n.js';
import { createIconsIn } from '../utils.js';

/** @type {HTMLElement|null} 只读栈（系统卡 + 跳转条，挂 #input-bar 尾部）。 */
let stackEl = null;
/** @type {HTMLElement|null} 只读跳转条（栈内）。 */
/** @type {HTMLButtonElement | null} */
let barEl = null;
/** @type {HTMLElement|null} 只读系统卡（栈内，跳转条上方）。 */
let cardEl = null;
/** @type {boolean} #input.disabled 的属主标记（卸载时恢复 false；他腿写 true 不背锅）。 */
let ownsInputDisabled = false;

/** 只读关闸是否在场（main/freeze.js 解冻腿的让位判据：解冻**不得**把只读禁用的
 *  输入件重新放开——同族先例 = 冻结对 clientReadOnly 的让位，本文件同一条纪律）。 */
export function isBotGroupReadonlyEngaged() {
  return !!(stackEl && stackEl.isConnected);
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

/** 卸载（幂等）：摘栈、恢复输入族可见、归还 #input.disabled。 */
export function unmountBotGroupReadonly() {
  if (stackEl) { stackEl.remove(); stackEl = null; }
  barEl = null;
  cardEl = null;
  const bar = document.getElementById('input-bar');
  if (bar) bar.classList.remove('is-bot-group-readonly');
  if (ownsInputDisabled) {
    const input = /** @type {HTMLInputElement} */ (document.getElementById('input'));
    if (input) input.disabled = false;
    ownsInputDisabled = false;
  }
}

/**
 * 同步只读跳转条 chrome（幂等；botMatch=null = 卸载）。
 * @param {any} botMatch 当前主窗活跃会话的 Bot 档案（syncMainSessionChrome 判定）
 */
export function syncBotGroupReadonlyChrome(botMatch) {
  const host = document.getElementById('input-bar');
  if (!host) return;
  const bridge = botMatch ? bridgeOf(botMatch) : null;
  if (!bridge) {
    if (barEl || cardEl || host.classList.contains('is-bot-group-readonly')) unmountBotGroupReadonly();
    return;
  }

  // 输入族关闸（GBP-SCN-014「直接输入被禁用」）：CSS 隐藏 + input.disabled 双保险
  // ——disabled 元素不收键盘事件，Enter/粘贴/组字全链路到不了发送判定。
  // 🔴 强制认领（ownsInputDisabled 恒 true）：冻结引擎（main/freeze.js）解冻腿会清
  // #input.disabled——认领后由 freeze 让位（isBotGroupReadonlyEngaged 判据）+ 本属主
  // 标记卸载时归还，两条所有权路径各自闭合，禁竞态抹闸。
  const input = /** @type {HTMLInputElement} */ (document.getElementById('input'));
  if (input && !input.disabled) { input.disabled = true; }
  ownsInputDisabled = true;
  host.classList.add('is-bot-group-readonly');

  if (!stackEl || !stackEl.isConnected) {
    stackEl = document.createElement('div');
    stackEl.className = 'bot-group-readonly-stack';
    host.appendChild(stackEl);
  }

  // 系统卡（跳转条上方；本地呈现面，随卸载摘除 —— 出群即消失）。
  const cardText = t('messages.botGroupReadonlyCard', { bot: bridge.botName });
  if (!cardEl) {
    cardEl = document.createElement('div');
    cardEl.className = 'bot-group-readonly-card';
    cardEl.setAttribute('role', 'status');
    cardEl.appendChild(buildIcon('bot'));
    cardEl.appendChild(document.createTextNode(cardText));
    stackEl.appendChild(cardEl);
  } else {
    cardEl.replaceChildren(buildIcon('bot'), document.createTextNode(cardText));
  }

  // 只读跳转条（整条 button；点击跳群 —— 动态 import 防静态环）。
  if (!barEl) {
    barEl = document.createElement('button');
    barEl.type = 'button';
    barEl.className = 'bot-group-readonly-bar';
    barEl.addEventListener('click', () => {
      void import('../messages.js')
        .then((m) => m.openConversation(bridge.conversationId, null))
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
    stackEl.appendChild(barEl);
    createIconsIn(stackEl);
  }
  const t1 = barEl.querySelector('.bgr-t1');
  const t2 = barEl.querySelector('.bgr-t2');
  if (t1) {
    t1.textContent = t('messages.botGroupStandingBy', { bot: bridge.botName, group: bridge.title || bridge.conversationId });
  }
  if (t2) t2.textContent = t('messages.botGroupReadonlyHint');
  barEl.setAttribute('aria-label', t1 ? t1.textContent : t('messages.botGroupReadonlyHint'));
}
