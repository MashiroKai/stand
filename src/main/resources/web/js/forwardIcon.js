// forwardIcon.js — 统一转发图标（唯一来源）。
//
// 作者 2026-12-19 14:22 裁定「转发图标的样式应该用这个」：曲线转发箭头 —— 箭头尖在右上、
// 箭尾自左下以圆弧扫上来，实心弧面（与媒体卡右上角「在 Canvas 打开」同一字形；几何沿用
// 既有 Canvas 角键的路径，不另造第二套曲线）。颜色继承 currentColor（亮/暗主题由宿主
// 令牌决定），尺寸由宿主 CSS 单点（.g2-fab svg / .msg-copy svg / .ui-btn-ic svg 等）。
//
// 叶子模块（零 import）：popArtifacts / messageSelect / messages / msgQuote /
// contextMenu（经 iconSvg 字段）/ recordingTranscriptTab / recordingMobile /
// forwardPicker 全部引用这一份，禁各处手抄 path。

/** 稳定标识：机械断言读它即可判定「多处是同一枚」（同 quoteLogo 的 data-icon 惯例）。 */
export const FORWARD_ICON_ID = 'forward-entry';

/** 路径表（导出给断言/取证帧直接比对 `d`，禁在别处抄第二份）。 */
export const FORWARD_ICON_PATH = 'M13.2 5.1c0-.86 1.02-1.3 1.65-.73l7.06 6.4c.44.4.44 1.08 0 1.48l-7.06 6.4c-.63.57-1.65.13-1.65-.73v-2.9c-4.3.14-7.02 1.42-9.06 4.06-.5.65-1.55.2-1.4-.6.9-4.7 3.9-8.5 10.46-8.9V5.1z';

/** 统一转发图标的内联 SVG（不写 width/height —— 盒尺寸由宿主 CSS 单点给）。 */
export const FORWARD_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"'
  + ` data-icon="${FORWARD_ICON_ID}" class="nf-fwd-ic" aria-hidden="true" focusable="false">`
  + `<path d="${FORWARD_ICON_PATH}"/></svg>`;

/** 统一转发图标 markup（给「按名取字形」的调用点一个口，禁各自持有字符串副本）。 */
export function forwardIcon() {
  return FORWARD_ICON;
}
