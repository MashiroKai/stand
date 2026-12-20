// chat.js 拆分(FE组件化批次三 2026-09-27):skill 气泡显示（纯渲染部分）可复用模块（行为保持）。
// D2（2026-12-17）：主会话 /ask 一次性问答退役，renderAskBubble 一并删除。
import { activeView } from '../chatView.js';
import { t } from '../i18n.js';
import { pinChatToBottom } from '../utils.js';
import { createMsgFooterBadge } from './durationBadges.js';

export function renderSkillBubble(skillName, text) {
  const chat = activeView.dom.chat;
  const row = document.createElement('div');
  row.className = 'row user';
  const bubble = document.createElement('div');
  bubble.className = 'bubble user';
  const label = document.createElement('div');
  label.className = 'ask-label';
  label.textContent = t('chat.skillLabel', { skill: skillName });
  const content = document.createElement('div');
  content.textContent = text;
  bubble.appendChild(label);
  bubble.appendChild(content);
  row.appendChild(bubble);
  // v1.2 unified footer (2026-09-06 补齐批): skill bubbles too.
  row.appendChild(createMsgFooterBadge(Date.now(), text));
  // A 侧 #491 单点落序（chat.js appendChatRow = `chat.append(row)`）随簇同位落此。
  chat.append(row);
  pinChatToBottom(activeView, chat, { force: true });
}
