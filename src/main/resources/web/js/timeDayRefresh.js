// timeDayRefresh.js — 本地日历日翻转 ⇒ 可见日期分桶文案自动重算的**调度单点**
// （UI 时间标签跨午夜批 2026-12-20，作者令「单独排个小批」）。
//
// 缺口：日期分层文案在 render 时按「当时」的 now 分桶（今天 HH:mm / 昨天 / 本周 /
// 星期X / M-D / MM-DD…），全仓没有周期刷新（refreshAllTimestamps 只有时制切换与
// locale 变化两个调用点；侧栏相同 fingerprint 跳过重建；fm-wake 只补拉数据）。
// 挂屏跨午夜/跨周/跨年后，可见文案停在旧分桶（绝对时刻本身没错，桶旧了）。
//
// 口径（边界，作者令）：
//   · **不许高频轮询** —— 一次性 timer 定到下一个本地午夜，到点后重臂（自然覆盖
//     跨周/跨年：它们都发生在某个本地午夜）；早触发（调度器提前唤醒）时日键未变
//     ⇒ 不派发、重臂延迟≈0，自然收敛到真实边界，不丢拍也不空转。
//   · **回前台/回网补刷** —— 睡眠/休眠会把 timer 整拍推迟；`visibilitychange`→可见
//     与 `fm-wake`（ws.js 的 visibility/pageshow/online 广播）两个唤醒源都按
//     「本地日历日是否真的变了」门控，变了才派发。两源同拍重复触发被日键闸幂等吸收。
//   · **只重算文案** —— 不动数据、不改布局、不发请求；数据补拉仍归 fm-wake 的
//     数据面消费者。
//
// 机制：本模块**零 import**（纯函数 + window 事件，Node 门禁可直接真跑——同
// askTimeDivider.js 的可测纪律）。日键翻转后向 window 派发 `nf:local-day-changed`
// 一枚事件；各时间标签面**自己**监听并就地重算（消费方按面就近，调度方不认识任何面）：
//   · timeFormat.js → refreshAllTimestamps()（主聊天 footer 分层档 + 全部 [data-ts-text]）
//   · sidebar.js    → .session-time 就地重算（fingerprint 跳过重建，本腿绕开它）
//   · messages.js   → 好友/群列表行时间（fmtTime 桶）+ 开窗日期行 syncDayLines
//   · askDialog.js  → .ask-time-divider 标签就地重算（实例内 col + tt 与 render 同源）

/** window 事件名：本地日历日已翻转（各面就地重算日期分桶文案的唯一信号）。 */
export const LOCAL_DAY_CHANGED = 'nf:local-day-changed';

/**
 * 下一个本地午夜（**严格晚于** nowMs）的 epoch 毫秒。
 *
 * 用本地 Y/M/D 日历算术构造（`new Date(y, m, d+1)`）：月/年滚动由 Date 归一化兜住，
 * 不做 86400000 定长加法（DST 日 23/25 小时也落真午夜）；「现在恰在午夜」时顺延
 * 到明天（返回值必须严格晚于入参，否则一次性 timer 会 0 延迟连发）。
 * @param {number} [nowMs] epoch 毫秒（缺省 = 当前时刻）
 * @returns {number}
 */
export function nextLocalMidnightMs(nowMs = Date.now()) {
  const d = new Date(nowMs);
  let next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  while (next.getTime() <= nowMs) {
    next = new Date(next.getFullYear(), next.getMonth(), next.getDate() + 1);
  }
  return next.getTime();
}

/**
 * 本地日历日键（`Y-M-D` 元组串；时区安全——永不过 UTC、不做定长差）。
 * 「日期是否变了」的唯一判据；与 messages.js 日期行的日键同形（同一条口径）。
 * @param {number} [ms] epoch 毫秒（缺省 = 当前时刻）
 * @returns {string}
 */
export function localDayKey(ms = Date.now()) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
}

let armed = false;
let lastDayKey = '';

/**
 * 日键变了才派发（幂等闸）：睡眠/休眠后 timer 与唤醒源可能同拍到达，重复派发被
 * 这里吸收；事件面失败只吞掉本枚事件，不影响调度寿命。
 * @param {string} reason 派发原因（诊断用：'midnight' | 'visible' | 'wake'）
 * @param {number} [nowMs] 可注入时钟（测试用）
 * @returns {boolean} 是否真的派发了
 */
function announceIfDayChanged(reason, nowMs = Date.now()) {
  const key = localDayKey(nowMs);
  if (key === lastDayKey) return false;
  lastDayKey = key;
  try {
    window.dispatchEvent(new CustomEvent(LOCAL_DAY_CHANGED, { detail: { reason } }));
  } catch (e) { console.error('[timeDayRefresh] dispatch failed:', e.message); }
  return true;
}

/** 重臂一次性午夜 timer：延迟 = 距下一个本地午夜的毫秒数（早触发自然收敛，见头注）。 */
function armMidnightTimer() {
  const delay = Math.max(0, nextLocalMidnightMs(Date.now()) - Date.now());
  window.setTimeout(() => {
    announceIfDayChanged('midnight');
    armMidnightTimer();
  }, delay);
}

/**
 * 武装调度（幂等闩：整页生命周期只装一次）。
 * 三条触发腿（全部过「日键真的变了」闸，其余时刻零动作零轮询）：
 *   ① 一次性午夜 timer（到点重臂）；
 *   ② `visibilitychange` → 回到可见；
 *   ③ `fm-wake`（ws.js：visibility/pageshow/online 广播）。
 */
export function startTimeDayRefresh() {
  if (armed) return;
  armed = true;
  lastDayKey = localDayKey();
  armMidnightTimer();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) announceIfDayChanged('visible');
  });
  window.addEventListener('fm-wake', () => { announceIfDayChanged('wake'); });
}
