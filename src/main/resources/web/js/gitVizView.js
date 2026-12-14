// gitVizView.js — Git 候选 / 证据视图入口（#4801 批 2026-12-14：统一交付面板退役后，
// 本模块收敛为 gitEvidenceView 的薄转发层——旧导出名原样保留，唯一调用方 projectTab.js 卡头钮）。
export { openGitEvidenceView as openGitViz, rerenderGitEvidenceView as rerenderGitVizPane } from './gitEvidenceView.js';

/** 帧消费者注销器（保留导出签名兼容调用方）。 */
export const disposeGitVizAskFrames = () => {};
