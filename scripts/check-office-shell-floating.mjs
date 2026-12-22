#!/usr/bin/env node
// check-office-shell-floating.mjs — Office 套件 Canvas 悬浮按钮设计闸（静态腿）
//
// 单源正文 = design-language/references/frontend/panel-spec.md §3.3「Canvas 悬浮按钮」
//（2026-12-18 作者令：按钮浮在内容上方、内容从按钮下方穿过）+ 台账 #5863
//（2026-12-22 作者报障：Office 套件没套 canvas 悬浮按钮设计、内容无法从底部穿过）。
//
// 判据（O1–O5，本闸只看 Office 壳自己，不重复 §3.3 F1–F5 的通用判定）：
//   O1  `js/viewers/officeShell.js` 的角位动作钮必须经单源挂载器 `mountCornerFabs`
//       挂载（1 枚可见钮自动呈圆形 `.g2-fab.stand-fab--bl/--br`、≥2 枚自动合成
//       组合胶囊）；手搓胶囊组（`renderPillGroup`）不得再现。
//   O2  Office 外层内容容器不得垫 `canvas-viewer-safe-bottom`（静态占位带把滚域
//       裁短 = §3.3.1 回归形「内容截在浮钮带上方」）。
//   O3  Office 三个滚域（word/ppt/excel）必须消费实测令牌 `--canvas-bottom-clearance`：
//       `.word-workspace`（自滚容器）、`.ppt-stage-col`/`.ppt-thumbs-drawer`（自滚区）、
//       `.excel-workspace`（流内工作表条坐在带顶）。
//   O4  上述滚域块禁写死像素底垫（padding-bottom 纯 px 字面量 = 红；改前 96/84/92
//       静态底垫即此失真）。
//   O5  单钮圆形档主态样式在场（`.office-shell .g2-fab.ui-pill-btn-primary`）——
//       脏存盘钮在 1 枚可见钮（圆形档）形态下仍取主态色。
//
// 本闸是硬闸，不设豁免台账。用法：
//   node scripts/check-office-shell-floating.mjs [--root=<dir>]
// 退出码：0 = 绿；1 = 红；2 = 环境错误。
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_OVERRIDE = (process.argv.find((a) => a.startsWith('--root=')) || '').slice(7);
const ROOT = ROOT_OVERRIDE ? resolve(ROOT_OVERRIDE) : fileURLToPath(new URL('..', import.meta.url));
const SHELL = join(ROOT, 'src', 'main', 'resources', 'web', 'js', 'viewers', 'officeShell.js');
const SPLIT = join(ROOT, 'src', 'main', 'resources', 'web', 'css', 'split.css');

if (!existsSync(SHELL) || !existsSync(SPLIT)) {
  console.error('office-shell-floating: web 树缺失');
  process.exit(2);
}

const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));

const js = stripComments(readFileSync(SHELL, 'utf8'));
const css = stripComments(readFileSync(SPLIT, 'utf8'));
const errors = [];
const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;

// O1 — 单源挂载器在场、手搓组退役。
if (!/mountCornerFabs/.test(js)) errors.push(`${lineOf(js, js.search(/officeShell/))}: officeShell 未接单源挂载器 mountCornerFabs（O1）`);
const handRolled = js.indexOf('renderPillGroup');
if (handRolled >= 0) errors.push(`${lineOf(js, handRolled)}: renderPillGroup 手搓胶囊组不得再现（O1）`);

// O2 — 外层容器不垫静态占位带。
const safeBottom = js.indexOf("canvas-viewer-safe-bottom");
if (safeBottom >= 0) errors.push(`${lineOf(js, safeBottom)}: office 外层容器禁挂 canvas-viewer-safe-bottom（O2，§3.3.1）`);

// O3/O4 — CSS 规则走查：滚域块消费实测令牌、禁写死像素底垫。
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selector: m[1].trim(), body: m[2], line: lineOf(css, m.index),
}));
const declsOf = (r, name) => [...r.body.matchAll(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'gi'))].map((m) => m[1].trim());
const blockFor = (sel) => rules.filter((r) => r.selector === sel);
const tokenPad = (sel, line) => {
  const blocks = blockFor(sel);
  if (!blocks.length) { errors.push(`${line}: 缺少 ${sel} 规则（O3）`); return; }
  const withToken = blocks.filter((r) => declsOf(r, 'padding-bottom').some((v) => /--canvas-bottom-clearance/.test(v)));
  if (!withToken.length) errors.push(`${line}: ${sel} padding-bottom 未消费 --canvas-bottom-clearance（O3）`);
  for (const r of blocks) {
    for (const v of declsOf(r, 'padding-bottom')) {
      if (/^\d+(?:\.\d+)?px$/.test(v.trim())) errors.push(`${r.line}: ${sel} padding-bottom 写死像素「${v.trim()}」（O4）`);
    }
  }
};
tokenPad('.word-workspace', 0);
tokenPad('.ppt-stage-col', 0);
tokenPad('.ppt-thumbs-drawer', 0);
tokenPad('.excel-workspace', 0);
// ppt 容器自身零底垫（滚动末垫下放到自滚区，O2 的容器侧对偶）。
for (const r of blockFor('.ppt-workspace')) {
  for (const v of declsOf(r, 'padding-bottom')) {
    if (/--canvas-bottom-clearance/.test(v)) errors.push(`${r.line}: .ppt-workspace 容器不得垫 clearance（滚动末垫归自滚区，O3）`);
  }
}

// O5 — 单钮圆形档主态样式。
if (!rules.some((r) => /\.g2-fab\.ui-pill-btn-primary/.test(r.selector))) {
  errors.push('0: 缺少 .office-shell .g2-fab.ui-pill-btn-primary 主态样式（O5，单钮圆形档）');
}

if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log('office shell floating contract: PASS');
