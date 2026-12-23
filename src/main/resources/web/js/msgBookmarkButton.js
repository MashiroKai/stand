// msgBookmarkButton.js — 消息行 footer 书签钮（chat-bookmarks 批 2026-12-23）。
//
// 作者令（2026-12-23 21:37 逐字）：「我需要给对话加一个书签功能，就是在footer加上
// 书签按钮，点了之后在搜索聊天记录面板，多一个书签栏，然后可以点击书签来跳转找到
// 消息。并且可以编辑每个书签的名字。」
//
// 定位：主会话消息行 footer（.duration-badge，与 footer 引用钮同一挂点/同一 rAF
// 收敛队列 msgQuote.js#drainQuoteButtonMounts）挂一枚 `.msg-copy` 键族书签钮；
// 星标收藏（popFavoriteStar.js「在 footer 加一个星星的收藏按钮」同族令）同写法：
// 描边/实心两态 = svg 呈现属性 + CSS `.is-on` 填充，高亮 = `--ds-fav-star`。
//
// 身份纪律（与引用钮「描述符取点击时的行载荷」同链）：书签身份 = 会话 sid + 消息
// mid —— `data-mid`（历史重放行的持久身份标）优先，缺席（活行）时按
// messageIdentity.messageMid({ts, role, text}) 现算（引擎落盘同一函数的逆命题）；
// 无 sid 行（ask 卡等）不挂钮。正文快照随点击取行描述符——round 边界 finishAi
// 刷新描述符后，下一次点击/同步即取新文。
//
// 模块纪律：叶子模块（只 import chatBookmarks / messageIdentity / i18n）——
// 被 msgQuote.js 装配点 import，绝不回指（零环）。
import { BOOKMARKS_CHANGE_EVENT, BOOKMARK_PATH, isBookmarked, toggleBookmark } from './chatBookmarks.js';
import { messageMid } from './messageIdentity.js';
import state from './state.js';
import { t } from './i18n.js';

/** 行 → 书签条目载荷（点击时解析，同引用钮描述符纪律）。无身份行 ⇒ null（不挂钮）。
 *  @returns {{sid: string, mid: string, title: string, excerpt: string, senderRole: 'user'|'assistant', ts: number}|null} */
export function bookmarkDescOfRow(row) {
  if (!row) return null;
  const d = /** @type {any} */ (row).__nfQuoteDesc || {};
  // AI 历史行描述符不带 sessionId（user 行带）——回落当前活跃会话（行恒属主视图
  // 当前会话；引用钮同律：msgQuote#resolveQuoteDesc「缺席回落 activeView.sessionId」）。
  const sid = String(d.sessionId || state.activeSessionId || '').trim();
  if (!sid) return null;
  const text = String(d.text || '').trim();
  const ts = Number(d.ts) || 0;
  const role = d.senderRole === 'user' ? 'user' : 'assistant';
  // 持久身份优先：历史重放行的 data-mid；活行按（ts, role, text）现算 mid。
  const mid = String((row.dataset && row.dataset.mid) || '').trim() || messageMid({ ts, role, text });
  if (!mid) return null;
  return { sid, mid, title: text.slice(0, 60), excerpt: text.slice(0, 200), senderRole: role, ts };
}

/** 构建 footer 书签钮（描述符点击时自读行载荷——构造零参数，装配点只管挂）。
 *  @returns {HTMLButtonElement} `.msg-copy.msg-bookmark-btn`（挂在 .duration-badge 内） */
export function createMsgBookmarkButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-copy msg-bookmark-btn';
  // 书签字形走 namespace SVG 构建（零裸 innerHTML，同收藏星 FAV_STAR 口径）。
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', BOOKMARK_PATH);
  svg.appendChild(path);
  btn.appendChild(svg);

  const sync = () => {
    const row = /** @type {any} */ (btn.closest('.row'));
    const desc = bookmarkDescOfRow(row);
    const on = !!desc && isBookmarked(desc.sid, desc.mid);
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const label = t(on ? 'chat.bookmark.remove' : 'chat.bookmark.add');
    btn.title = label;
    btn.setAttribute('aria-label', label);
  };
  sync();
  // 书签变化（本行点击 / 面板移除 / 另一端 WS 同步）→ 钮态跟随；按钮离场即摘监听
  // （防徽章随行替换后监听泄漏，popFavoriteStar 同纪律）。
  const onChange = () => {
    if (!btn.isConnected) { window.removeEventListener(BOOKMARKS_CHANGE_EVENT, onChange); return; }
    sync();
  };
  window.addEventListener(BOOKMARKS_CHANGE_EVENT, onChange);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const desc = bookmarkDescOfRow(/** @type {any} */ (btn.closest('.row')));
    if (!desc) return;
    const on = toggleBookmark(desc);
    sync();
    if (on) {
      // 点亮动效（重触发：先移再加 class，收藏星同款）。
      btn.classList.remove('is-pop');
      void btn.offsetWidth;
      btn.classList.add('is-pop');
    }
    window.__showToast?.(t(on ? 'chat.bookmark.added' : 'chat.bookmark.removed'), 'success');
  });

  return btn;
}

/** 行 footer 挂书签钮：行带消息身份（data-mid 或可现算 mid 的描述符）才挂；
 *  每枚 `.duration-badge` 一枚（幂等，已有即跳过）。装配点 =
 *  msgQuote.js#drainQuoteButtonMounts（与引用钮同一 rAF 收敛腿，分帧补页脱管行
 *  逐帧重试的契约自动继承）。 */
export function mountBookmarkFooterButton(rowEl) {
  if (!rowEl || !rowEl.isConnected) return;
  if (!bookmarkDescOfRow(rowEl)) return;
  const badges = Array.from(rowEl.querySelectorAll(':scope > .duration-badge'));
  badges.forEach((badge) => {
    if (!badge || badge.querySelector('.msg-bookmark-btn')) return;
    badge.appendChild(createMsgBookmarkButton());
  });
}
