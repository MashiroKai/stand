// openAppIcons.js — 「打开方式」里的**通用**图标（唯一来源，零依赖叶子模块）。
//
// 作者令（2026-12-12）：「为什么要自己绘制，我是说用它们的原图标。它们原生的图标」。
// ⇒ 编辑器/终端/Office 一律渲染后端从**本机已安装应用本身**提取的真实图标
//   （`<img src="/api/project-open-apps/<id>/icon">`）。本模块**不再手绘任何品牌图形**，
//   只保留三类与品牌无关的通用面：
//     · 内置（浏览器内文件面板）/ 文件管理器：文件夹面
//     · 终端：命令行提示符面
//     · 通用回落：`</>`（提取不到原生图标时用，绝不冒用别家的标志）
//
// 因而本文件不认识任何产品：新装一个编辑器不需要在这里加条目。

/** 内置浏览器入口 / 文件管理器：沿用既有 lucide folder-open 视觉。 */
const FOLDER_SVG =
  '<svg data-editor-icon="folder" class="project-open-app-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>';

/** 终端入口（Windows Terminal / iTerm / Terminal）：提示符面。 */
const TERMINAL_SVG =
  '<svg data-editor-icon="terminal" class="project-open-app-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';

/** 无原生图标时的稳健回落（通用代码图标，绝不假装成某个产品）。 */
const GENERIC_SVG =
  '<svg data-editor-icon="generic" class="project-open-app-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>';

/**
 * 通用回退图标（只在「没有可提取的原生图标」时使用）。
 * @param {string} id 探测到的 appId（仅用于区分内置/终端两类通用面）
 * @returns {string} 16×16 内联 SVG
 */
export function openAppIconSvg(id) {
  const key = String(id || '');
  if (key === 'builtin' || key === 'file-manager' || key === 'finder') return FOLDER_SVG;
  if (key === 'terminal' || key === 'iterm') return TERMINAL_SVG;
  return GENERIC_SVG;
}
