// chat.js 拆分(FE组件化批次三 2026-09-27):时长与徽章显示 可复用模块(行为保持)。
import { t } from '../i18n.js';
// formatFooterTime = footer-time 批（2026-10-06）的分层 footer label（今天仍为纯
// 时钟 formatHm 语义，更早按本地日历日加日期层）——A 侧 chat.js 本簇改动随簇迁入。
import { messageFooter } from '../chatItem.js';
// retire-report-block PR B（design §5）：`<report>` 块退役 ⇒ 依赖它的 ack 池
// 分派（hasOutputBlock → ack）一并退役；✻ 字句回到 think 池（报告块纪元之前的口径）。
// badge-tip-mix 机制回插（Reapply e818dc14e，2026-11-23 作者令「保留机制，文案后续再补」）：
// 每 6 次徽章出现 1 条「提示：」使用提示，与浪漫池物理分离（badgeTips.js）。
import { defaultBadgeTipMixer, composeTipPhrase } from './badgeTips.js';

/**
 * Format milliseconds into a human-readable duration string.
 * e.g. 5000 -> "5s", 93000 -> "1m 33s", 547000 -> "9m 7s"
 */
export function formatDuration(ms) {
  const totalSeconds = ms / 1000;
  if (totalSeconds < 1) return '< 1s';
  const rounded = Math.round(totalSeconds);
  if (rounded < 60) return rounded + 's';
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return minutes + 'm ' + seconds + 's';
}

/**
 * Format duration for live timer display (always ticking, no rounding).
 * e.g. 3500 -> "3s", 65000 -> "1m 5s", 3700000 -> "1h 1m 40s"
 */
export function formatLiveDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return totalSeconds + 's';
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return minutes + 'm ' + seconds + 's';
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hours + 'h ' + mins + 'm ' + seconds + 's';
}

/**
 * Cosmology-themed thinking phrases — now powered by i18n.
 * Keys: think.0 through think.18. {d} is replaced with the formatted duration.
 */
const THINKING_COUNT = 19;

/** Shared draw: `seed != null` = deterministic `seed % count`（live 腿种子 =
 *  徽章计数、回放腿 = 消息下标 —— 轮内必然前进 ⇒ 不连出同条）；无种子随机。
 *  轮换机制沿用 think 池原形（2026-11-23 作者令「轮换沿用现机制」）。 */
function pickFromPool(prefix, count, durationMs, seed) {
  const idx = seed != null
    ? ((seed % count) + count) % count
    : Math.floor(Math.random() * count);
  return '✻ ' + t(prefix + idx, { d: formatDuration(durationMs) });
}

/**
 * Pick a cosmology-themed thinking phrase with duration embedded.
 * e.g. "Counted some stars for 12s"
 * 每次调用 = 一次徽章出现：混入器（badgeTips.js，每 6 次出现 1 条使用提示，绝不连出两条）
 * 命中时以「提示：」标注的提示文案代替浪漫文案（composeTipPhrase），时长仍保留；其余走浪漫池（无标注）。
 * @param {number} durationMs
 * @param {number} [seed]
 * @param {{next: () => (string|null)}} [tipMixer] 可注入（测试用），默认模块级混入器
 * @returns {string} The full phrase text with duration.
 */
export function pickThinkingPhrase(durationMs, seed, tipMixer = defaultBadgeTipMixer) {
  // badge-tip-mix 机制（Reapply e818dc14e）：混入器命中 ⇒ 「提示：」tip 短语；
  // miss ⇒ 浪漫池（pickFromPool 轮换，seed 语义不变）。
  const tip = tipMixer.next();
  const d = formatDuration(durationMs);
  if (tip) return composeTipPhrase(tip, d);
  return pickFromPool('think.', THINKING_COUNT, durationMs, seed);
}

/**
 * 回合字句取词单点（retire-report-block PR B）：`<report>` 块已退役，旧日的
 * 「有块 ⇒ think / 零块 ⇒ ack」分派随之消失——一律走 think 池（报告块纪元之前
 * 的口径）。文本参数保留：调用面仍传消息全文，未来要引入新判据不必改签名。
 * @param {string} text 该条消息的全文
 * @param {number} durationMs
 * @param {number} [seed]
 * @returns {string}
 */
export function pickTurnPhrase(text, durationMs, seed) {
  return pickThinkingPhrase(durationMs, seed);
}

/**
 * Plain message footer badge (v1.2 unified footer form): time + copy.
 *
 * The SINGLE builder for every non-duration footer path (2026-09-06 footer
 * 补齐批): user bubbles, injected bubbles, no-duration AI/ask-answer
 * fallbacks, thinking rows, tool rows, agent rows, ask questions. Duration
 * footers (final AI/ask answers) still go through
 * createDurationBadgeElement, which carries the phrase/model metadata the
 * turn header needs — plain footers deliberately carry NO data-nf-phrase so
 * turnGroup.findDoneBadge never mistakes them for done markers.
 *
 * The divider is a true separator: inserted only between the time span and
 * the copy button — never a leading or trailing orphan. Missing timestamp →
 * copy-only; missing copyText → time-only (single element, no divider).
 *
 * @param {number} [timestamp] epoch millis (0/absent → no time span)
 * @param {string} [copyText] (empty/absent → no copy button)
 * @returns {HTMLElement}
 */
export function createMsgFooterBadge(timestamp, copyText) {
  // 装配单点 = chatItem.messageFooter（消息条目统一批 2026-11-18；本函数仅保留
  // A 侧的字段/档位映射：分层日期 label 档 = 'day'）。
  return messageFooter({
    timestamp,
    copyText,
    timeFormat: 'day',
  });
}

/**
 * Create a duration badge DOM element (pill style).
 *
 * v1.2 user ruling (2026-08-21 12:08): AI bubble footers are uniformly
 * time + copy only — no phrase, no model tag in the footer. The phrase
 * (with embedded duration) and model name still travel on the badge as
 * dataset attributes (data-nf-phrase / data-nf-model) so the turn-group
 * summary row (#346) can recover them: live path via main.js, history
 * reload via turnGroup.groupSegment. The summary row is now the sole
 * display home of the phrase/model metadata.
 *
 * @param {number} durationMs
 * @param {string} [model]
 * @param {number} [seed]
 * @param {number} [timestamp] - epoch millis for display
 * @param {string} [copyText] - copy button text; omit = footer carries no copy button
 * @returns {HTMLElement}
 */
export function createDurationBadgeElement(durationMs, model, seed, timestamp, copyText) {
  // 装配单点 = chatItem.messageFooter（消息条目统一批 2026-11-18）：phrase/model
  // 走 duration 元数据档（#346 汇总行回读，footer 本体仍只渲染时间 + 复制）。
  // turn header 的 ✻ 段回读 data-nf-phrase ⇒ live 与两条回放腿自动同面。
  return messageFooter({
    timestamp,
    copyText,
    timeFormat: 'day',
    duration: { phrase: pickTurnPhrase(copyText, durationMs, seed), model },
  });
}

/**
 * Render a subtle duration badge below an AI bubble.
 */
export function renderDurationBadge(bubble, durationMs, model, seed, timestamp, copyText) {
  if (!bubble) return;
  const row = bubble.closest('.row');
  if (!row) return;
  const badge = createDurationBadgeElement(durationMs, model, seed, timestamp, copyText);
  row.appendChild(badge);
}
