// openAppIcons.js — 「打开方式」下拉里每个编辑器的**专属标识**（唯一来源，零依赖叶子模块）。
//
// 作者令（2026-12-12）：「这些编辑器都应该显示它们自己的图标」（此前所有编辑器共用
// 通用 `</>` 图标，个体不可辨识）。
//
// 为什么是内联 SVG 而不是真实应用图标：探测结果只是**路径**，JVM 侧取 exe 图标要平台私有
// API（mac 已有 .icns→png 缓存分支，后端以 `icon` URL 下发时前端优先用它）；16px 下品牌色
// 方块 + 产品标志在明/暗主题都清晰（JetBrains 官方标识本身就是字母方块），且零外网请求、
// 零运行时解码 ⇒ 离线可用、不需要额外字体或图片资产。真实应用图标仍**优先**：`iconUrl`
// 在场时前端渲染 `<img>`，本模块只覆盖「没有可提取图标」的绝大多数情况。
//
// 未知 id 一律回落到通用代码图标（`generic`），绝不编造某个产品的标志。

const TILE_STROKE = 'stroke="rgba(255,255,255,.22)" stroke-width=".7"';

/** 明暗通吃的最小可读性：整格方块（与「内置」文件夹图标同光学尺寸）+ 白色标志，
 *  白色内描边保证深色底上仍有边界。 */
function tile(id, color, glyph) {
  return `<svg data-editor-icon="${id}" class="project-open-app-svg" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x=".35" y=".35" width="15.3" height="15.3" rx="3.9" fill="${color}" ${TILE_STROKE}/>${glyph}</svg>`;
}

/** 官方标志的等比缩放安放（24 网格 → 方块内 12px 见方，四方留 2px 内距）。 */
function scaledMarkup(path24) {
  return `<g transform="translate(2 2) scale(0.5)">${path24}</g>`;
}

/** 字母标志（JetBrains 家族的真实标识形态：彩色方块 + 产品首字母）。 */
function monogram(id, color, letters, size = 7) {
  const y = size > 8 ? 12.6 : 10.9;
  return tile(
    id,
    color,
    `<text x="8" y="${y}" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif" font-size="${size}" font-weight="700" fill="#ffffff" letter-spacing="0">${letters}</text>`
  );
}

/** 产品形状标志（白色描边/填充，落彩色方块上）。 */
function mark(id, color, glyph) {
  return tile(id, color, glyph);
}

/** 内置浏览器入口（与「内置」同源的文件夹面）：沿用既有 lucide folder-open 视觉。 */
const FOLDER_SVG =
  '<svg data-editor-icon="folder" class="project-open-app-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>';

/** 终端入口（Windows Terminal / iTerm / Terminal）。 */
const TERMINAL_SVG =
  '<svg data-editor-icon="terminal" class="project-open-app-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';

/** 未知编辑器的稳健回落（通用代码图标，绝不假装成某个产品）。 */
const GENERIC_SVG =
  '<svg data-editor-icon="generic" class="project-open-app-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>';

/** id → 专属标志（产品名/颜色的单一来源）。 */
const EDITOR_ICONS = {
  // VS Code / Insiders：官方标志（24 网格原路径等比缩放进方块），不是通用代码图标。
  vscode: mark(
    'vscode',
    '#0E7CCA',
    scaledMarkup(
      '<path fill="#fff" d="M23.15 2.587 18.21.077a1.5 1.5 0 0 0-1.705.29l-9.46 8.63-4.12-3.128a1 1 0 0 0-1.276.057L.327 7.261A1 1 0 0 0 .326 8.74L3.899 12 .326 15.26a1 1 0 0 0 .001 1.479L1.65 17.94a1 1 0 0 0 1.276.057l4.12-3.128 9.46 8.63a1.5 1.5 0 0 0 1.704.29l4.942-2.512A1.5 1.5 0 0 0 24 19.824V4.176a1.5 1.5 0 0 0-.85-1.589zm-5.5 14.71L11.6 12l6.05-5.297z"/>'
    )
  ),
  'vscode-insiders': mark(
    'vscode-insiders',
    '#1F9D63',
    scaledMarkup(
      '<path fill="#fff" d="M23.15 2.587 18.21.077a1.5 1.5 0 0 0-1.705.29l-9.46 8.63-4.12-3.128a1 1 0 0 0-1.276.057L.327 7.261A1 1 0 0 0 .326 8.74L3.899 12 .326 15.26a1 1 0 0 0 .001 1.479L1.65 17.94a1 1 0 0 0 1.276.057l4.12-3.128 9.46 8.63a1.5 1.5 0 0 0 1.704.29l4.942-2.512A1.5 1.5 0 0 0 24 19.824V4.176a1.5 1.5 0 0 0-.85-1.589zm-5.5 14.71L11.6 12l6.05-5.297z"/>'
    )
  ),
  // Cursor：鼠标指针（产品名的字面形态）。
  cursor: mark(
    'cursor',
    '#4B5563',
    '<polygon points="4.4,2.6 4.4,12.2 6.9,9.7 8.3,12.9 9.8,12.2 8.4,9.1 11.7,9.1" fill="#fff"/>'
  ),
  // Windsurf：帆 + 浪。
  windsurf: mark(
    'windsurf',
    '#0E8A8A',
    '<path d="M8.6 2.4v8.4H3.2z" fill="#fff"/><path d="M2.6 12.2c1.5 0 1.5 1 3 1s1.5-1 3-1 1.5 1 3 1" stroke="#fff" stroke-width="1.1" fill="none" stroke-linecap="round"/>'
  ),
  trae: monogram('trae', '#1F2937', 'T', 10.4),
  // Antigravity：浮起的箭头（抗重力）。
  antigravity: mark(
    'antigravity',
    '#6D4AFF',
    '<path d="M8 2.6 11.4 8.3H9.2v2.8H6.8V8.3H4.6z" fill="#fff"/><path d="M3.4 12.7h9.2" stroke="#fff" stroke-width="1.1" stroke-linecap="round"/>'
  ),
  zed: monogram('zed', '#33414F', 'Z', 10.4),
  // ZCode：编辑器里最可辨识的提示符形态（与 Zed 的字母区分开）。
  zcode: mark(
    'zcode',
    '#0E7490',
    '<path d="M4.3 5.2 7.1 8l-2.8 2.8" stroke="#fff" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 10.9h3.4" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>'
  ),
  sublime: monogram('sublime', '#FF8A00', 'S', 10.4),
  // Notepad++：绿本 + 「++」角标（官方绿本标识的极简形态）。
  notepadpp: tile(
    'notepadpp',
    '#7CB342',
    '<text x="7.3" y="11.4" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif" font-size="7.4" font-weight="700" fill="#fff">N</text><path d="M11.6 3.9v2.4M10.4 5.1h2.4" stroke="#fff" stroke-width="1.1" stroke-linecap="round"/>'
  ),
  // JetBrains 家族：官方标识本身就是「彩色方块 + 产品首字母」。
  'jetbrains-idea': monogram('jetbrains-idea', '#E4553F', 'IJ'),
  'jetbrains-webstorm': monogram('jetbrains-webstorm', '#0C9CA8', 'WS'),
  'jetbrains-pycharm': monogram('jetbrains-pycharm', '#21A46B', 'PC'),
  'jetbrains-goland': monogram('jetbrains-goland', '#2F86C9', 'GO'),
  'jetbrains-clion': monogram('jetbrains-clion', '#1F9E6E', 'CL'),
  'jetbrains-phpstorm': monogram('jetbrains-phpstorm', '#8B5CF6', 'PS'),
  'jetbrains-rubymine': monogram('jetbrains-rubymine', '#E2455B', 'RM'),
  'jetbrains-rider': monogram('jetbrains-rider', '#B4553F', 'RD'),
  'jetbrains-datagrip': monogram('jetbrains-datagrip', '#2AA36B', 'DG'),
  'jetbrains-rustrover': monogram('jetbrains-rustrover', '#D2691E', 'RR'),
};

/**
 * 打开方式行图标：内置/文件管理器/终端走既有 lucide 面，编辑器走各自专属标志，
 * 其余一律通用回落（不在表里 = 不认识，绝不冒用别人家的标志）。
 * @param {string} id
 * @returns {string} 16×16 内联 SVG
 */
export function openAppIconSvg(id) {
  const key = String(id || '');
  if (key === 'builtin' || key === 'file-manager' || key === 'finder') return FOLDER_SVG;
  if (key === 'terminal' || key === 'iterm') return TERMINAL_SVG;
  return EDITOR_ICONS[key] || GENERIC_SVG;
}

/** 是否为本表登记过的专属标志（测试与排障用；`folder`/`terminal`/`generic` 不算）。 */
export function hasEditorIcon(id) {
  return Object.prototype.hasOwnProperty.call(EDITOR_ICONS, String(id || ''));
}
