// scrollPill.js — 会话面浮条胶囊的**唯一实现**（作者令 2026-11-06 07:39 逐字：
// 「我们消息框的回到底部的按钮不要自己造 要跟 新消息通知 搜索聊天记录跳转 使用同一套」）。
//
// ── 一族三消费（同一 DOM 结构 / 同一类名 `.scroll-new-pill` / 同一形态声明
//    css/chat.css / 同一令牌 / 同一动效 / 同一出现-消失语义）──────────────
//   ① 新消息通知  js/utils.js  `syncScrollPill`（主窗 + 每个 agent 弹窗，view 级计数）
//   ② 回到底部    js/utils.js 同上（无未读、只是距底 ≥ SHOW_AFTER_PX 时的同一枚）；
//                 好友/群/设备 js/messages.js `fmSyncFollowPill`（同一工厂）
//   ③ 搜索回跳    js/searchReturnPill.js（锚点/降级语义自带，形态与落位走本组件）
//
// **基准判定**（为什么以 `.scroll-new-pill` 为基准，而不是以「回到底部」为准）：
//   · 它先存在（新消息通知 2026-09 起、搜索回跳 2026-11-01 起，两者本就共用这一类名
//     与 chat.css 同名段；「回到底部」2026-11-05 才新造）；
//   · 它改动面更小：收编 = 删掉新造的那一套，基准侧零改动；
//   · 它被作者见过更多次（每轮对话都会出现 ↓N，搜索跳转天天用）。
//   反向路径（把通知/搜索改成新造那条）不在本批范围 —— 作者原话是「不要自己造」。
//
// ── 唯一形态声明 ────────────────────────────────────────────────────────
// 形态（玻璃材质 / 28px 高 / --ds-radius-pill / --ds-fs-hint / 横居中 / hover 与
// 按下的底色阶 / nf-pill-in 进场 / reduced-motion 关动效）**只在 css/chat.css 的
// `.scroll-new-pill` 段**；本文件不写任何内联外观，只写落位（bottom）一个几何量。
// 落位公式三消费同一式：视口矩形反算（手机层收编窗的 offsetParent 与桌面不同，
// offsetTop 算术会错位），`bottom = 宿主底缘 − 参照件顶缘 + 净空`。
//
// ── 出现/消失语义（计数型消费统一两条腿）───────────────────────────────
//   · 腿 A（未读）：离开底部期间到达了**真实新消息** ⇒ 「↓ N 条新消息」；
//   · 腿 B（拐点）：无未读、但距底 ≥ SHOW_AFTER_PX ⇒ 「回到底部」；
//   · 回到贴底（任何原因：本机发送 / 到达跟随 / 点击）⇒ 两腿同时收敛为隐藏。
//   搜索回跳消费不走 sync（它自己管出现时机：跳转落地才出、用户滚离即隐），
//   但仍复用同一套**落位 / 进场动画 / 点击原语**。
//
// ── 单槽互斥（作者 2026-12-13 裁定逐字：「显示消息条数的气泡以及回到底部的气泡，
//    强制要求只能有一个，不能这样两行显示两个」）──────────────────────────
// **同一宿主任意时刻最多 1 枚提示胶囊可见**，优先级 = 搜索回跳（落地即占位）
// > 未读计数 > 回到底部（见 RANK）。高优先级出现 ⇒ 低优先级就地收起（保留其内部
// 计数，不清零）；低优先级想出现而上位在场 ⇒ 让位。没有堆叠、没有上抬：槽位只有
// 一个，落位公式也只有一式。

import { t } from './i18n.js';
import { resolveBottomFloatAnchor } from './bottomFloatLayer.js';

/**
 * 拐点阈值（px，距底距离）。取值依据 = 主会话**实测**的单行消息行距
 * （`utils.js` NEAR_BOTTOM_PX 头注的实测表：单行气泡 44.47、行高 65.47、
 * **行距 75.47px**）。320 ≈ 4.2 行 ⇒「往上翻了四行以上」才给拐点键：
 *   · 低于 2 行（≤160）⇒ 手指一扫就弹，等于常驻，违背「不许常驻」；
 *   · 高于一屏（812/900）⇒ 用户已经彻底丢了上下文，键出现得太晚；
 *   · 320 也大于 AT_BOTTOM_PX（200）⇒ 与「仍在贴底」判定零重叠。
 */
export const SHOW_AFTER_PX = 320;

/** 「仍算贴底」的容差（px）—— 与 utils.js NEAR_BOTTOM_PX (200) 同档；本组件自持一份
 *  只作 sync 的缺省判定（调用方可显式传 atBottom 复用调用方的单次探测）。 */
export const AT_BOTTOM_PX = 200;

/** 同宿主提示胶囊的优先级档（唯一的槽位判据，见头注「单槽互斥」）。
 *  取值只决定**谁占那唯一的槽**，不影响几何（落位公式全族一式）。 */
export const RANK = { searchReturn: 3, unread: 2, backToBottom: 0 };

/** 距底距离（px）；`el` 非法 ⇒ Infinity（视为离底最远，永远显）。 */
export function bottomDistance(el) {
  if (!el) return Infinity;
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

/** 是否「已离开底部够远」（腿 B 的唯一判据）。 */
export function scrolledUpBeyond(el, threshold = SHOW_AFTER_PX) {
  return bottomDistance(el) >= threshold;
}

/** prefers-reduced-motion 读点（每次点击读一次：用户可运行中切换）。 */
function reduceMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** 在册胶囊（同宿主显隐互斥的唯一登记处；无堆叠、无上抬几何）。 */
const livePills = new Set();

/**
 * 装配一枚会话面胶囊（三消费共用）。
 *
 * @param {{
 *   host: HTMLElement,                            // 定位宿主（胶囊的落位参照面）
 *   scrollEl: HTMLElement,                        // 被滚动的消息流
 *   anchor?: () => (Element|null),                // 底部参照件（输入区/输入条/页脚）；其顶缘之上落位
 *   gap?: number,                                 // 与参照件顶缘的净空（缺省 12）
 *   onReturn?: () => void,                        // 「回到贴底」后置动作（宿主清未读计数）
 *   onActivate?: () => void,                      // 自定义点击行为（缺省 = 平滑贴底）
 *   labelFor?: (o: {count: number, state: string}) => string,  // 自定义文案
 *   priority?: number,                            // 固定优先级档（RANK.*；缺省按计数派生）
 *   selfManaged?: boolean,                        // 显隐由消费方自管（元件不代它 sync 复活）
 *   attrs?: Record<string, string>,               // 额外属性（QA 断言面/语义标记）
 *   ariaLive?: 'polite'|'off',
 *   persistAtBottom?: boolean,                    // 贴底**不清零**（见下方 unreadjump 段）
 * }} opts
 * @returns {{el: HTMLElement, sync: (o: {count?: number, atBottom?: boolean, allowReturn?: boolean}) => void,
 *            show: () => void, hide: () => void, refresh: () => void, label: () => void,
 *            scrollToBottom: (o?: {smooth?: boolean}) => void,
 *            count: () => number, destroy: () => void}}
 */
export function createScrollPill(opts) {
  const {
    host, scrollEl, anchor = null, gap = 12, onReturn = null,
    onActivate = null, labelFor = null, priority = null, selfManaged = false, attrs = null,
    ariaLive = 'polite', persistAtBottom = false,
  } = opts;
  if (!host || !scrollEl) throw new Error('scrollPill: host / scrollEl required');

  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'scroll-new-pill hidden';
  el.setAttribute('aria-live', ariaLive);
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  host.appendChild(el);

  let count = 0;
  let visible = false;
  /** 消费方最后一次下发的门闩（`allowReturn` / 贴底持久位）——互斥让位后用 recheck
   *  重放它，而不是用空参把门闩缺省成「放行」。 */
  let lastGate = { allowReturn: true, persist: persistAtBottom };

  /** 落位：参照件顶缘之上；无参照件 ⇒ 宿主底缘之上。
   *  ⚠ 不用 offsetTop 算术：手机层会话窗会被 navController 收编进 `.mobile-page`
   *  （offsetParent 与桌面不同），几何一律按**视口矩形**反算，两侧同一公式。 */
  function park() {
    const box = (el.offsetParent || host).getBoundingClientRect();
    // 与底部悬浮层统一算位：同宿主有多选转发悬浮钮组在场时让位到它上方（同一算式）。
    const refEl = resolveBottomFloatAnchor(host, anchor);
    const top = refEl ? refEl.getBoundingClientRect().top : box.bottom;
    el.style.bottom = `${Math.max(0, Math.round(box.bottom - top + gap))}px`;
  }

  function paint() {
    const label = labelFor
      ? labelFor({ count, state: el.dataset.state || '' })
      : (count >= 1 ? t('chat.newMessages', { n: count }) : t('chat.backToBottom'));
    if (el.textContent !== label) el.textContent = label;
    el.setAttribute('aria-label', label);
    el.dataset.unread = String(count);
  }

  function show() {
    if (visible) return;
    // ── 单槽互斥（pill-dedupe 批 2026-11-07 作者令「回到底部和新消息 这俩会同时出现
    // 这俩功能是一样的 应该去重」+ 2026-12-13 复审裁定「强制要求只能有一个，不能
    // 这样两行显示两个」）：同一宿主**任意时刻最多一枚可见**。优先级见 RANK：
    //   ③ 搜索回跳「回到跳转前位置」（跳转落地即占位，绝不与计数/回底并列）
    //   > ② 未读计数「↓ N 条」
    //   > ⓪ 无未读的「回到底部」
    // 上位出现 ⇒ 下位就地收起（保留其内部计数，不清零）；下位想出现而上位在场 ⇒
    // 让位（不 show）。没有堆叠位、没有上抬量。
    // ⚠ 次序：先判让位、**再占位**、最后收起下位。收起下位会触发它的 resync 回位，
    // 若本枚此时尚未占位（还带 .hidden），它会把自己唤醒回来 ⇒ 两枚同时可见。
    const myPrec = prec();
    for (const p of livePills) {
      if (p === api || p.el.parentElement !== host || p.el.classList.contains('hidden')) continue;
      if (p.prec() > myPrec) return;          // 更高档在场 ⇒ 本枚让位
    }
    visible = true;
    paint();
    park();
    el.classList.remove('hidden');
    for (const p of livePills) {
      if (p === api || p.el.parentElement !== host || p.el.classList.contains('hidden')) continue;
      p.hideKeepCount();                      // 更低档 ⇒ 收起（计数不丢）
    }
  }

  /** 本枚的优先级档（RANK；固定档优先，其余按未读计数派生）。 */
  function prec() {
    if (typeof priority === 'number') return priority;
    return count >= 1 ? RANK.unread : RANK.backToBottom;
  }

  /** 显隐是否由消费方自管（true ⇒ 互斥让位后不被元件代 sync 复活）。 */
  function isSelfManaged() { return selfManaged; }

  /** 收起但**不清零**（互斥让位用；hide() 是语义收起，会清计数）。 */
  function hideKeepCount() {
    if (!visible) return;
    visible = false;
    el.classList.add('hidden');
    resyncHost(host);
  }

  /** 让位期结束后按**消费方最后下发的状态**还位（不清零、不猜几何之外的语义）。
   *  为什么不能 `sync({})`：空参会把 `allowReturn` 缺省成 true，等于绕过 `#4698`
   *  的 `suppressReturn` 闩，把「回到底部」在上位胶囊收起的瞬间错误放出来。
   *  这里只重放门闩与贴底持久位，其余（计数 / 距底）照常现算。 */
  function recheck() {
    sync({ allowReturn: lastGate.allowReturn, persistAtBottom: lastGate.persist });
  }

  /** 同宿主兄弟重新自判（本枚让位/收起后，被压住的另一枚要能按自己的状态重新出现
   *  —— 否则「新消息」收起后「回到底部」会一直不回来、搜索回跳收起后底座胶囊也不
   *  回来）。只唤醒**显隐由 sync 派生**的兄弟：`selfManaged` 的消费方（搜索回跳）
   *  自己决定出现/消失时机，元件不得代它复活一枚已被它收起（并已摘监听）的胶囊。
   *  递归安全：兄弟 show() 撞到更高档就返回，不会乒乓。 */
  function resyncHost(h) {
    for (const p of livePills) {
      if (p === api || p.el.parentElement !== h) continue;
      if (p.selfManaged()) continue;
      if (p.el.classList.contains('hidden')) p.recheck();
    }
  }

  function hide() {
    count = 0;
    if (!visible) return;
    visible = false;
    el.classList.add('hidden');
    resyncHost(host);
  }

  /**
   * 唯一同步点（滚动 / 到达计数 / 回底三路都汇到这里；幂等、自愈）。
   * @param {{count?: number, atBottom?: boolean, persistAtBottom?: boolean, allowReturn?: boolean}} o
   *   `allowReturn:false` —— 「回到底部」这一档**此刻不许出现**（G1：程序化跳转刚落地，
   *   用户还没动过手；跳转自身的滚动不是用户意图）。计数档不受影响。缺省 true = 既有行
   *   为逐字不变。
   */
  function sync(o = {}) {
    if (typeof o.count === 'number') count = Math.max(0, o.count);
    const atBottom = o.atBottom === undefined ? bottomDistance(scrollEl) < AT_BOTTOM_PX : !!o.atBottom;
    const persist = o.persistAtBottom !== undefined ? !!o.persistAtBottom : persistAtBottom;
    const allowReturn = o.allowReturn === undefined ? true : !!o.allowReturn;
    // 记录消费方本次下发的门闩（recheck 还位时按它重放，绝不用空参把它缺省掉）。
    lastGate = { allowReturn, persist };
    if (atBottom && !persist) { count = 0; hide(); paint(); return; }
    if (count >= 1 || (allowReturn && !atBottom && scrolledUpBeyond(scrollEl))) show();
    else hide();
    // 隐藏态也落一次文案/计数（真值可见于 aria 与 data-unread）：G1 要求点击后胶囊
    // 不许「原地变脸」成回到底部，读数也必须同时归零 —— 不画的话 dataset 还挂着旧
    // 计数，等于对外说谎。
    paint();
  }

  /** 贴底（点击胶囊 / 本机发送共用）。`smooth` 缺省 = 尊重 reduced-motion。 */
  function scrollToBottom(o = {}) {
    const smooth = o.smooth === undefined ? !reduceMotion() : !!o.smooth;
    count = 0;
    visible = false;
    el.classList.add('hidden');
    if (smooth && typeof scrollEl.scrollTo === 'function') {
      scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
    } else {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
    if (onReturn) onReturn();
  }

  // 点击腿：自定义行为优先（搜索回跳），否则 = 平滑贴底（回到底部 / ↓N）。
  el.addEventListener('click', () => { if (onActivate) onActivate(); else scrollToBottom(); });

  const api = {
    el,
    sync,
    show,
    hide,
    /** 重新落位（宿主布局变化：多行输入长高、键盘弹起、窗口改尺寸）。 */
    refresh() { if (visible) park(); },
    /** 重画文案（locale 切换 / 降级换挡）。 */
    label() { if (visible) paint(); },
    scrollToBottom,
    count: () => count,
    /** 优先级档（show() 的让位判据；RANK 或计数派生）。 */
    prec,
    /** 显隐是否由消费方自管（resyncHost 的跳过判据）。 */
    selfManaged: isSelfManaged,
    /** 让位后按消费方最后下发的门闩还位（resyncHost 用；不对外当 API 语义）。 */
    recheck,
    hideKeepCount,
    destroy() { el.remove(); visible = false; count = 0; livePills.delete(api); },
  };
  livePills.add(api);
  return api;
}

// 底部悬浮层占用变化（多选悬浮钮进场/退场）时，重新落位当前可见的胶囊。
if (typeof document !== 'undefined') {
  document.addEventListener('nf:bottom-float-changed', () => {
    for (const p of livePills) {
      try { p.refresh(); } catch { /* noop */ }
    }
  });
}
