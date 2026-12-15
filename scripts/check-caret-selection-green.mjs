#!/usr/bin/env node
// check-caret-selection-green.mjs — 光标色 + 文字选区高亮色静态防复活闸
// （2026-12-15 作者令「光标颜色以及多选的颜色…之前是绿色的，现在变成黑色了。需要回滚」）
//
// Why a gate：47d75336c（2026-12-11 dark-input-contrast）给表单控件加了
// `caret-color: var(--color-text)`（特异性高于 base.css 的 `* { caret-color: #07c160 }`），
// 把输入框光标从身份绿改成了正文黑；同批引入的 color-scheme 又让浏览器 UA 默认
// `::selection` 底色偏离原绿色。2026-12-15 回滚只把两处颜色恢复为身份绿
// `--color-primary`（#07c160），本闸把该结论钉死在静态面：
//
//   G1 `--color-primary` 仍是冻结身份绿 #07c160（不许被换成别色）。
//   G2 base.css 保留全局绿色 caret 规则（`*` + 表单控件高特异性兜底
//      `:root :is(input, textarea, select)`，后者压过 botMode.css 的深色覆盖）。
//   G3 base.css 声明全局 `::selection` 底色走 `--color-primary`（或等值 #07c160）。
//   G4 inputSurface.css / settingsRows.css 里的 caret-color 声明只许是身份绿
//      （这两个文件是 47d75336c 的落点，也是本次回滚点）。
//
// 用法：node scripts/check-caret-selection-green.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境错误。

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CSS = join(ROOT, 'src', 'main', 'resources', 'web', 'css');
const GREEN_RE = /(?:var\(--color-primary\)|#07c160)(?![\w-])/i;
const failures = [];
const pass = [];
function check(id, cond, detail) {
  if (cond) pass.push(`${id} ${detail}`);
  else failures.push(`${id} ${detail}`);
}
function read(file) {
  const p = join(CSS, file);
  if (!existsSync(p)) throw new Error(`missing ${p}`);
  return readFileSync(p, 'utf8');
}
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}
/** 取所有「selector { body }」简单块（足够覆盖本闸的顶层/单层规则）。 */
function blocks(src) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(stripComments(src)))) out.push({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] });
  return out;
}
function decl(body, prop) {
  const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:([^;]+)`, 'i'));
  return m ? m[1].trim() : null;
}

try {
  const base = read('base.css');
  const inputSurface = read('inputSurface.css');
  const settingsRows = read('settingsRows.css');

  // G1 身份绿令牌值
  check('G1', /--color-primary\s*:\s*#07c160\s*;/i.test(base),
    'base.css --color-primary 仍为冻结身份绿 #07c160');

  // G2 全局绿色 caret（* + 表单控件高特异性兜底）
  const baseBlocks = blocks(base);
  const starCaret = baseBlocks.find((b) => b.sel === '*' && decl(b.body, 'caret-color'));
  check('G2a', !!starCaret && GREEN_RE.test(decl(starCaret.body, 'caret-color')),
    `base.css * caret-color 必须是身份绿（当前 ${starCaret ? decl(starCaret.body, 'caret-color') : '缺失'}）`);
  const formCaret = baseBlocks.find((b) =>
    /^:root\s+:is\(\s*input\s*,\s*textarea\s*,\s*select\s*\)$/.test(b.sel) && decl(b.body, 'caret-color'));
  check('G2b', !!formCaret && GREEN_RE.test(decl(formCaret.body, 'caret-color')),
    `base.css :root :is(input, textarea, select) caret-color 必须是身份绿（当前 ${formCaret ? decl(formCaret.body, 'caret-color') : '缺失'}）`);

  // G3 全局绿色 ::selection 高亮
  const sel = baseBlocks.find((b) => b.sel === '::selection');
  const selBg = sel ? (decl(sel.body, 'background-color') || decl(sel.body, 'background')) : null;
  check('G3', !!selBg && GREEN_RE.test(selBg),
    `base.css ::selection 底色必须是身份绿（当前 ${selBg || '缺失'}）`);

  // G4 回滚落点文件里的 caret-color 声明只许身份绿
  for (const [file, src] of [['inputSurface.css', inputSurface], ['settingsRows.css', settingsRows]]) {
    for (const b of blocks(src)) {
      const v = decl(b.body, 'caret-color');
      if (!v) continue;
      check('G4', GREEN_RE.test(v), `${file} ${b.sel} caret-color=${v}（必须为身份绿）`);
    }
  }
} catch (e) {
  console.error(`caret-selection-green: ERROR — ${String(e && e.message || e)}`);
  process.exit(2);
}

for (const p of pass) console.log(`PASS ${p}`);
for (const f of failures) console.log(`FAIL ${f}`);
if (failures.length) {
  console.log(`\ncaret-selection-green: RED — ${failures.length} violation(s)`);
  process.exit(1);
}
console.log(`\ncaret-selection-green: PASS (${pass.length} checks)`);
