// recordingActions.js — 录音列表/文稿共用的行级动作（导出 · 转发 · 重命名 · 删除确认）。
//
// 手机列表左滑/长按菜单、桌面侧栏右键/悬停菜单与文稿页都走这一份，避免导出下载、
// 转发载荷拼装与删除确认文案各写一遍。所有用户可见文案走 i18n（t()）。

import { t } from '../i18n.js';
import { statusIcon } from '../utils.js';
import { FORWARD_ICON } from '../forwardIcon.js';
import { exportRecording } from './recordingApi.js';
import { transcriptPlainText, forwardSourceOf } from './recordingPanelCore.js';

/**
 * 是否可「交给智能体」：仅已转写完成且确有正文的录音可用（运行中/失败/空转写禁用）。
 * @param {any} rec 列表摘要或详情
 * @param {number} [blockCount] 已知正文块数（详情页可传）
 * @returns {boolean}
 */
export function canForwardRecording(rec, blockCount) {
  if (!rec) return false;
  const status = String(rec.status || '');
  if (status !== 'completed') return false;
  if (rec.error && (rec.error.code || rec.error.message)) return false;
  if (typeof blockCount === 'number') return blockCount > 0;
  if (rec.segmentCount != null && Number(rec.segmentCount) > 0) return true;
  if (Array.isArray(rec.segments)) return rec.segments.length > 0;
  return rec.segmentCount == null;
}

/**
 * 触发浏览器下载 Markdown 文本。
 * @param {{markdown?: string, fileCard?: {name?: string}|null}} exported
 * @param {string} title
 */
export function downloadMarkdown(exported, title) {
  const md = String(exported?.markdown || '');
  if (!md) return;
  const name = String(exported?.fileCard?.name || `${title || t('recording.doc.title')}.md`);
  try {
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
  } catch { /* 下载不可用：导出记录仍留在页面上 */ }
}

/**
 * 规范化导出响应（与页面状态同形）。
 * @param {any} body
 */
export function normalizeExported(body) {
  return {
    markdownPath: String(body?.markdownPath || ''),
    markdown: String(body?.markdown || ''),
    suggestedPrompt: String(body?.suggestedPrompt || ''),
    terms: Array.isArray(body?.terms) ? body.terms : [],
    fileCard: body?.fileCard && typeof body.fileCard === 'object' ? body.fileCard : null,
  };
}

/**
 * 导出 Markdown（可选同时下载）。
 * @param {string} id
 * @param {{title?: string, download?: boolean}} [opts]
 */
export async function exportMarkdownForRecording(id, { title = '', download = true } = {}) {
  const body = await exportRecording(id);
  const exported = normalizeExported(body);
  if (download) downloadMarkdown(exported, title);
  return exported;
}

/**
 * 「交给智能体」：导出 Markdown 文件卡 → 统一转发弹窗。
 * @param {string} id
 * @param {any} recording 列表摘要或详情
 * @param {{exported?: any, vpNames?: Record<string,string>}} [opts]
 */
export async function forwardRecording(id, recording, { exported = null, vpNames = {} } = {}) {
  const exp = exported && exported.markdown
    ? exported
    : await exportMarkdownForRecording(id, { title: String(recording?.title || ''), download: false });
  const bodyText = exp && exp.markdown
    ? exp.markdown
    : transcriptPlainText(recording || {}, vpNames);
  const fc = exp && exp.fileCard
    ? { ...exp.fileCard, name: String(exp.fileCard.name || ''), path: String(exp.markdownPath || ''), text: String(exp.markdown || '') }
    : null;
  const source = forwardSourceOf({ ...(recording || {}), id }, bodyText, { fileCard: fc });
  if (!source) {
    const err = new Error(t('recording.doc.forwardEmpty'));
    /** @type {any} */ (err).code = 'EMPTY_TRANSCRIPT';
    throw err;
  }
  const { openForwardPicker } = await import('../forwardPicker.js');
  await openForwardPicker({
    ...source,
    defaultPrompt: exp && exp.suggestedPrompt ? exp.suggestedPrompt : '',
    terms: exp && Array.isArray(exp.terms) ? exp.terms : [],
    fileCard: fc,
  });
  return exp;
}

/**
 * 桌面端居中玻璃重命名卡（与确认卡同材质；手机端走底部卡）。
 * @param {{title?: string, value?: string, onSave?: (title: string) => (void | Promise<void>)}} opts
 * @returns {() => void} 关闭函数
 */
export function openRenameDialog({ title = '', value = '', onSave } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'swipe-confirm-overlay conv-delete-confirm-overlay rm-rename-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const card = document.createElement('div');
  card.className = 'swipe-confirm-card conv-delete-confirm-card rm-rename-card';

  const h3 = document.createElement('h3');
  h3.className = 'swipe-confirm-title conv-delete-confirm-title';
  h3.textContent = t('recording.rename.title');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'nf-field rm-rename-input';
  input.value = String(value || '');
  input.placeholder = t('recording.rename.placeholder');
  input.setAttribute('aria-label', t('recording.rename.title'));
  input.autocomplete = 'off';
  input.spellcheck = false;

  const err = document.createElement('p');
  err.className = 'swipe-confirm-desc conv-delete-confirm-desc rm-rename-error';
  err.hidden = true;
  err.setAttribute('role', 'alert');

  const btns = document.createElement('div');
  btns.className = 'swipe-confirm-actions conv-delete-confirm-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'swipe-confirm-btn conv-delete-confirm-btn swipe-confirm-btn-cancel conv-delete-confirm-btn-cancel';
  cancelBtn.textContent = t('recording.voiceprint.cancelBtn');

  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.className = 'swipe-confirm-btn conv-delete-confirm-btn swipe-confirm-btn-confirm swipe-confirm-btn-primary';
  okBtn.textContent = t('recording.voiceprint.saveBtn');

  const cleanup = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); cleanup(); }
  };
  document.addEventListener('keydown', onKey);
  cancelBtn.addEventListener('click', cleanup);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(); });
  const submit = async () => {
    const next = String(input.value || '').trim();
    if (!next) {
      err.textContent = t('recording.rename.nameRequired');
      err.hidden = false;
      input.focus();
      return;
    }
    okBtn.disabled = true;
    try {
      await onSave?.(next);
      cleanup();
    } catch (e) {
      const code = String(/** @type {any} */ (e)?.code || '');
      err.textContent = code ? t('recording.list.errorLine', { code }) : t('recording.doc.failedTitle');
      err.hidden = false;
      okBtn.disabled = false;
    }
  };
  okBtn.addEventListener('click', () => { void submit(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); void submit(); }
  });

  btns.append(cancelBtn, okBtn);
  card.append(h3, input, err, btns);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  requestAnimationFrame(() => { input.focus(); input.select(); });
  return cleanup;
}

/**
 * 桌面端删除确认（复用通用确认卡 DOM 类）；返回清理函数。
 * @param {{title: string, onConfirm: () => (void | Promise<void>)}} opts
 */
export async function confirmDeleteRecording({ title, onConfirm }) {
  const { showConfirmModal } = await import('../components/swipeActions.js');
  return showConfirmModal({
    title: t('recording.delete.title'),
    message: t('recording.delete.desc', { title }),
    confirmLabel: t('recording.delete.confirm'),
    cancelLabel: t('recording.voiceprint.cancelBtn'),
    danger: true,
    onConfirm,
  });
}

/** 行内动作图标 HTML（统一复用 statusIcon 的 lucide 字形）。 */
export const RECORDING_ICON = {
  rename: (size = 18) => statusIcon('pencil', size),
  // #5766：转发键是**全站统一转发入口**（作者 2026-12-19 14:22 裁定 + #5454 单源），
  // 必须取 forwardIcon.js 的曲线箭头——此前 B 批误用 lucide 'forward' 字形，破单源。
  // 曲线箭头 SVG 不带宽高，尺寸由宿主 CSS 单点（.swipe-btn svg / .rm-inline-menu
  // button svg / .row-menu svg 同档），故 size 参数退役。
  forward: () => FORWARD_ICON,
  export: (size = 18) => statusIcon('download', size),
  delete: (size = 18) => statusIcon('trash', size),
  more: (size = 18) => statusIcon('ellipsis', size),
  cancel: (size = 18) => statusIcon('x', size),
};
