// quoteConstants.js — 引用/选区共用的上限常量（叶子模块，零 import）。
// 为什么要拆出来：msgQuote.js 与 selectionAsk.js 互相需要对方（msgQuote 菜单要
// 调 selectionAsk 的选区解释入口，selectionAsk 要读引用上限常量）。把常量放
// 叶子，边 = msgQuote → selectionAsk、两者 → quoteConstants，静态图保持无环
// （scripts/check-circular.mjs 门禁）。值本身零变化（原 definition 在 msgQuote）。
export const MAX_PENDING_QUOTES = 8;
export const SELECTION_CONTEXT_CHARS = 300;
