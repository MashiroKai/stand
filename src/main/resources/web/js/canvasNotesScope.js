// canvasNotesScope.js — Canvas「文档笔记」圆钮（#canvas-notes-fab）可见范围判据**单点**
// （范围收紧批 2026-12-12，作者令逐字：「这个按钮不要到处都出现，要限定在它支持的
//   文档范围内。」）
//
// 为什么需要这一档：可见性此前只由「扩展名白名单 + diff 态」两件事决定（原
// canvasNotes.isNoteableEntry），于是**同一份受支持文档在不支持它工作的视图里**
// （源码视图 / 只有占位骨架 / 渲染面还没就绪）照样挂出圆钮——按了也标不上高亮。
//
// 本文件把「文档笔记到底能落在哪」写成机器判据，口径全部来自 viewer 自身的
// **挂载点**（唯一真源，不引用第二份扩展名表、不复制选择器到调用方）：
//   ① markdown 渲染视图：`.canvas-md-viewer`（viewers/markdown.js:1596 挂载；
//      笔记高亮落点见 canvasNotes.hydratePane 的 md 分支）
//   ② PDF 文本层容器：`.pdf-pages`（viewers/pdf.js:69；高亮落点 = 页内 .textLayer）
//   ③ Canvas HTML 同源 iframe：`iframe[data-nf-canvas-html]`（viewers/html.js:609）
// 三者缺一 ⇒ 本功能无处落笔 ⇒ 圆钮不挂。
//
// 扩展名白名单**借用既有单点** mdHtmlGate（md/markdown/html/htm + pdf），
// 不新写第二个数组（跨语言枚举见 mdHtmlGate.js 头注）。
//
// 视图否决（这些态下上述三类面在 DOM 里都不存在，或落笔无意义）：
//   · 源码视图 `pane.dataset.sourceMode === '1'`（viewers/shared.js:696 置位）
//   · Diff 视角 `pane.dataset.diffMode === '1'`（diffView 挂载态）
// 非文档页签（URL/iframe 页、面板页、接管/巡检面）走 NOTES_NON_DOC_TYPES 硬否决。

import { isMdHtmlFile, isPdfFile } from './mdHtmlGate.js';

/** 非文档页签类型（这些 type 的页签没有可落笔的文档面）。 */
export const NOTES_NON_DOC_TYPES = new Set([
  'url',
  'browser-takeover',
  'browser-watch',
  'cu-watch',
  'projects',
  'flows',
  'teams',
  'filechanges',
  'flow-run',
  'terminals',
]);

/** 文档笔记可落笔的**渲染面**选择器（唯一真源；调用方只引用本常量，不自写选择器）。 */
export const NOTES_SURFACE_SELECTOR = '.canvas-md-viewer, .md-viewer, .pdf-pages, iframe[data-nf-canvas-html]';

/**
 * 路径是否落在文档笔记支持的文档类型内（扩展名判据仍走 mdHtmlGate 单点）。
 * @param {string} [path]
 * @returns {boolean}
 */
export function isNotesDocPath(path) {
  return isMdHtmlFile(path) || isPdfFile(path);
}

/**
 * 页签 → 文档笔记的文档路径（不支持 ⇒ 空串）。只做**身份/类型**判定，
 * 不含视图判定（视图腿见 notesScope）。
 * @param {{type?: string, absPath?: string, filePath?: string}|null|undefined} entry
 * @returns {string}
 */
export function notesDocPath(entry) {
  if (!entry) return '';
  if (entry.type && NOTES_NON_DOC_TYPES.has(entry.type)) return '';
  const p = entry.absPath || entry.filePath || '';
  return p && isNotesDocPath(p) ? p : '';
}

/**
 * 文档笔记圆钮的完整可见范围判定：文档身份 ∧ 视图可控 ∧ 落笔面在场。
 * @param {{type?: string, absPath?: string, filePath?: string, paneEl?: HTMLElement}} entry
 * @param {HTMLElement|null|undefined} pane 当前激活页签的 pane
 * @returns {{ok: boolean, docPath: string, pane: HTMLElement|null, reason: string}} reason 供测试/排障断言
 */
export function notesScope(entry, pane) {
  const docPath = notesDocPath(entry);
  if (!entry) return { ok: false, docPath: '', pane: pane || null, reason: 'no-entry' };
  if (entry.type && NOTES_NON_DOC_TYPES.has(entry.type)) return { ok: false, docPath: '', pane: pane || null, reason: 'non-doc-type' };
  const raw = entry.absPath || entry.filePath || '';
  if (!raw) return { ok: false, docPath: '', pane: pane || null, reason: 'no-path' };
  if (!docPath) return { ok: false, docPath: '', pane: pane || null, reason: 'type-out-of-scope' };
  if (!pane) return { ok: false, docPath: raw, pane: null, reason: 'no-pane' };
  if (pane.dataset && pane.dataset.sourceMode === '1') return { ok: false, docPath: raw, pane, reason: 'view-source' };
  if (pane.dataset && pane.dataset.diffMode === '1') return { ok: false, docPath: raw, pane, reason: 'view-diff' };
  if (!pane.querySelector(NOTES_SURFACE_SELECTOR)) return { ok: false, docPath: raw, pane, reason: 'view-no-doc-surface' };
  return { ok: true, docPath: raw, pane, reason: 'ok' };
}
