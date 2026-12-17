// input.js 拆分（FE组件化批次四 2026-09-27）：输入模式族（skill/compact 模式进入退出 + 指示器 + 草稿态恢复） 可复用模块（行为保持）。
// D2（2026-12-17）：主会话 /ask 一次性问答退役 —— askMode 输入模式与 #ask-indicator 一并删除。
import { activeView } from '../chatView.js';
import { t } from '../i18n.js';

function updateInputIndicator() {
  const skillEl = document.getElementById('skill-indicator');
  const skillLabel = document.getElementById('skill-indicator-label');
  const compactEl = document.getElementById('compact-indicator');
  const input = activeView.dom.input;
  // Skill/Compact mode — mutually exclusive
  if (activeView.skillMode) {
    if (skillEl) {
      if (skillLabel) skillLabel.textContent = activeView.skillModeSource === 'flow' ? 'FLOW' : (activeView.skillModeName || 'SKILL');
      skillEl.classList.add('show');
      const w = skillEl.offsetWidth + 12;
      input.style.paddingLeft = Math.max(w, 56) + 'px';
    } else {
      input.style.paddingLeft = '';
    }
    if (compactEl) compactEl.classList.remove('show');
  } else if (activeView.compactMode) {
    if (skillEl) skillEl.classList.remove('show');
    if (compactEl) compactEl.classList.add('show');
    input.style.paddingLeft = '';
    const w = compactEl.offsetWidth + 12;
    input.style.paddingLeft = Math.max(w, 48) + 'px';
  } else {
    if (skillEl) skillEl.classList.remove('show');
    if (compactEl) compactEl.classList.remove('show');
    input.style.paddingLeft = '';
  }
}

// ---------- Skill Mode ----------
export function enterSkillMode(skillName, description, argumentHint, source) {
  if (activeView.skillMode) {
    // Already in skill mode — if it's a different skill, switch; otherwise do nothing
    if (activeView.skillModeName === skillName) return;
    cancelSkillMode();
  }
  activeView.skillMode = true;
  activeView.skillModeName = skillName;
  activeView.skillModeSource = source || '';
  activeView.skillModeDesc = description || '';
  activeView.skillModeArgHint = argumentHint || '';
  updateInputIndicator();
  activeView.dom.input.placeholder = argumentHint || t('input.skillPlaceholder');
  activeView.dom.input.focus();
}

export function cancelSkillMode() {
  if (!activeView.skillMode) return;
  activeView.skillMode = false;
  activeView.skillModeName = '';
  activeView.skillModeSource = '';
  activeView.skillModeDesc = '';
  activeView.skillModeArgHint = '';
  updateInputIndicator();
  activeView.dom.input.placeholder = t('input.placeholder');
}

// ---------- Compact Mode ----------
export function enterCompactMode() {
  if (activeView.compactMode) return;
  // Cancel other modes if active
  if (activeView.skillMode) cancelSkillMode();
  activeView.compactMode = true;
  updateInputIndicator();
  activeView.dom.input.placeholder = t('input.compactPlaceholder');
  activeView.dom.input.focus();
}

export function cancelCompactMode() {
  if (!activeView.compactMode) return;
  activeView.compactMode = false;
  updateInputIndicator();
  activeView.dom.input.placeholder = t('input.placeholder');
}

// Restore skill mode from per-session draft data.
// Unlike enterSkillMode, this does NOT focus the input.
// 视图尚未创建（冷启动期 WS 帧先于 setActiveView 到达）时没有可恢复的输入条 ⇒ 直接返回，
// 否则 `activeView.skillMode` 在 null 上赋值会抛 TypeError 打断该帧的其余处理。
export function applyInputModes(skillData) {
  if (!activeView) return;
  activeView.skillMode = false;
  activeView.skillModeName = '';
  activeView.skillModeSource = '';
  activeView.skillModeDesc = '';
  activeView.skillModeArgHint = '';

  if (skillData) {
    activeView.skillMode = true;
    activeView.skillModeName = skillData.name || '';
    activeView.skillModeSource = skillData.source || '';
    activeView.skillModeDesc = skillData.desc || '';
    activeView.skillModeArgHint = skillData.argHint || '';
  }

  updateInputIndicator();

  if (activeView.skillMode) {
    activeView.dom.input.placeholder = activeView.skillModeArgHint || t('input.skillPlaceholder');
  } else {
    activeView.dom.input.placeholder = t('input.placeholder');
  }
}
