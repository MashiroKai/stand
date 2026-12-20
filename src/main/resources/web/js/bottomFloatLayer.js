// bottomFloatLayer.js — 底部悬浮层共享排布（「回到底部/未读」胶囊 + 多选转发悬浮钮组）。
//
// 作者 2026-12-19 03:46 裁定：多选操作条改为悬浮按钮，并与「回到底部」胶囊放进
// **同一套底部悬浮层排布规则**（统一算位置 / 转发态下让位），禁止各写死偏移：
//   · 落位算式全族一式（与 scrollPill.park 同源）：`bottom = 宿主底缘 − 参照件顶缘 + 净空`，
//     一切按视口矩形反算（手机层收编页的 offsetParent 与桌面不同，offsetTop 算术会错位）；
//   · 占用者登记：某宿主上有可见的悬浮控件（多选转发钮组）时，胶囊的参照件改取该控件
//     （让位到它上方），否则回落原参照件（输入条 / 页脚）；双方都走这一个判据。

/** host → Set<Element>（占用底部悬浮层的可见浮件；每宿主可登记多件，取最靠上者）。 */
const occupants = new WeakMap();

/**
 * 登记一个底部悬浮占用件（幂等）。返回注销函数。
 * @param {Element|null} host 定位宿主（与 createScrollPill 的 host 同元素）
 * @param {Element|null} el 浮件根节点
 * @returns {() => void}
 */
export function registerBottomFloatOccupant(host, el) {
  if (!host || !el) return () => {};
  let set = occupants.get(host);
  if (!set) { set = new Set(); occupants.set(host, set); }
  set.add(el);
  return () => {
    const cur = occupants.get(host);
    if (cur) cur.delete(el);
  };
}

/** 浮件当前是否真实可见（未 hidden、在文档中、有面积）。 */
function isVisibleFloat(el) {
  if (!el || !el.isConnected) return false;
  if (el.hidden) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/**
 * 宿主上当前可见且最靠上的占用件（无则 null）。
 * @param {Element|null} host
 * @returns {Element|null}
 */
export function visibleBottomFloatOccupant(host) {
  const set = host ? occupants.get(host) : null;
  if (!set) return null;
  let best = null;
  let bestTop = Infinity;
  for (const el of set) {
    if (!isVisibleFloat(el)) continue;
    const top = el.getBoundingClientRect().top;
    if (top < bestTop) { bestTop = top; best = el; }
  }
  return best;
}

/**
 * 底部浮件的参照件解析：可见占用件（让位到其上方）优先，否则回落给定参照件。
 * @param {Element|null} host
 * @param {(() => Element|null)|Element|null} fallbackAnchor
 * @returns {Element|null}
 */
export function resolveBottomFloatAnchor(host, fallbackAnchor) {
  const occ = visibleBottomFloatOccupant(host);
  if (occ) return occ;
  if (typeof fallbackAnchor === 'function') {
    try { return fallbackAnchor(); } catch { return null; }
  }
  return fallbackAnchor || null;
}

/**
 * 把一个绝对定位浮件停靠在参照件顶缘之上（全族唯一算式）。
 * @param {HTMLElement|null} el 定位元素（已是 absolute / fixed 内联或样式）
 * @param {Element|null} host 定位宿主
 * @param {Element|null} anchorEl 参照件（其顶缘之上）
 * @param {number} [gap] 净空 px（缺省 8）
 */
export function parkAboveAnchor(el, host, anchorEl, gap = 8) {
  if (!el || !host) return;
  const box = (el.offsetParent || host).getBoundingClientRect();
  const top = anchorEl ? anchorEl.getBoundingClientRect().top : box.bottom;
  el.style.bottom = `${Math.max(0, Math.round(box.bottom - top + gap))}px`;
}
