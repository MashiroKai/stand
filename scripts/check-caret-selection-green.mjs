#!/usr/bin/env node
// check-caret-selection-green.mjs — 光标色 + 文字选区高亮色静态防复活闸
// （2026-12-15 作者令「光标颜色以及多选的颜色…之前是绿色的，现在变成黑色了。需要回滚」；
//   2026-12-17 作者裁定选区底色「C · 历史浅绿 42%」，见 G3）
//
// Why a gate：47d75336c（2026-12-11 dark-input-contrast）给表单控件加了
// `caret-color: var(--color-text)`（特异性高于 base.css 的 `* { caret-color: #07c160 }`），
// 把输入框光标从身份绿改成了正文黑；同批引入的 color-scheme 又让浏览器 UA 默认
// `::selection` 底色偏离原绿色。2026-12-15 回滚先恢复为身份绿实色 `--color-primary`
// （#07c160）；2026-12-17 作者反馈「多选复制…绿色有点太深」并裁定候选 C，选区底色改为
// 历史微信浅绿 `--st-bubble-user`（#95ec69）42% 浅染。本闸把结论钉死在静态面：
//
//   G1 `--color-primary` 仍是冻结身份绿 #07c160（不许被换成别色）。
//   G2 base.css 保留全局绿色 caret 规则（`*` + 表单控件高特异性兜底
//      `:root :is(input, textarea, select)`，后者压过 botMode.css 的深色覆盖）。
//   G3 base.css 声明全局 `::selection` 底色为历史浅绿 42% 浅染
//      `color-mix(in srgb, var(--st-bubble-user) 42%, transparent)`；
//      其前可选一条同族回退 `rgb(var(--st-brand-green) / 0.30)`（无 color-mix() 的引擎用）；
//      不得改选区前景色（不得出现 `color:`）。
//   G4 inputSurface.css / settingsRows.css 里的 caret-color 声明只许是身份绿
//      （这两个文件是 47d75336c 的落点，也是本次回滚点）。
//   G5 我方绿泡选中态（2026-12-23 21:55 作者报障「多选自己的文字看不见…我的气泡
//      是绿色的，多选的那个框也是绿色的」——全局 42% 浅染落进绿泡 = 同色自染，
//      选框 vs 气泡 1.0:1 不可见）：base.css 必须存在作用域选中态规则 ——
//      G5a 我方绿泡面（.bubble 缺省绿 + .dropbox-msg-bubble，附加 + 后代两种
//          形态）反转气泡自身令牌对：background: var(--nf-bub-ours-ink) +
//          color: var(--color-bubble-user)（零新色值，读数 ≈11.6:1）；
//      G5b 白/染色角色（.bubble.theirs / .ai / .peer / .injected）恢复裁定 C
//          全局浅绿 42%（回退同族规则同 G3b）并 color: inherit。
//
// 用法：node scripts/check-caret-selection-green.mjs [--root=<dir>]
// 退出码：0 = 绿；1 = 红；2 = 环境错误。

import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GREEN_RE = /(?:var\(--color-primary\)|#07c160)(?![\w-])/i;
const SEL_TINT_RE = /^color-mix\(\s*in\s+srgb\s*,\s*var\(--st-bubble-user\)\s+42%\s*,\s*transparent\s*\)$/i;
const SEL_FALLBACK_RE = /^rgb\(\s*var\(--st-brand-green\)\s*\/\s*0\.30\s*\)$/i;

/** 取所有「selector { body }」简单块（足够覆盖本闸的顶层/单层规则）。 */
function blocks(src) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  let stripped = src.replace(/\/\*[\s\S]*?\*\//g, '');
  while ((m = re.exec(stripped))) out.push({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] });
  return out;
}
function decl(body, prop) {
  const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:([^;]+)`, 'i'));
  return m ? m[1].trim() : null;
}
/** 按声明顺序取出一行规则里的全部声明（同名属性可重复，如回退 + 生效两行）。 */
function allDecls(body) {
  const out = [];
  const re = /(?:^|;)\s*([\w-]+)\s*:([^;]+)/g;
  let m;
  while ((m = re.exec(body))) out.push({ prop: m[1].toLowerCase(), val: m[2].trim().replace(/\s+/g, ' ') });
  return out;
}

export function runCaretSelectionGreenAudit(rootDir = ROOT) {
  const cssDir = join(rootDir, 'src', 'main', 'resources', 'web', 'css');
  const failures = [];
  const pass = [];
  const check = (id, cond, detail) => {
    if (cond) pass.push(`${id} ${detail}`);
    else failures.push(`${id} ${detail}`);
  };
  const read = (file) => {
    const p = join(cssDir, file);
    if (!existsSync(p)) throw new Error(`missing ${p}`);
    return readFileSync(p, 'utf8');
  };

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

    // G3 全局绿色 ::selection 高亮（2026-12-17 裁定：历史浅绿 42% 浅染）
    const sel = baseBlocks.find((b) => b.sel === '::selection');
    const selDecls = sel ? allDecls(sel.body) : [];
    const bgDecls = selDecls.filter((d) => d.prop === 'background' || d.prop === 'background-color');
    const effective = bgDecls.length ? bgDecls[bgDecls.length - 1].val : null;
    const fallbacks = bgDecls.slice(0, -1).map((d) => d.val);
    check('G3a', !!effective && SEL_TINT_RE.test(effective),
      `base.css ::selection 底色必须是历史浅绿 42% 浅染 color-mix(in srgb, var(--st-bubble-user) 42%, transparent)（当前 ${effective || '缺失'}）`);
    check('G3b', fallbacks.every((v) => SEL_FALLBACK_RE.test(v)),
      `base.css ::selection 前置回退只许同族身份绿 30% rgb(var(--st-brand-green) / 0.30)（当前 ${fallbacks.length ? fallbacks.join(' | ') : '无'}）`);
    const fg = selDecls.find((d) => d.prop === 'color');
    check('G3c', !fg,
      `base.css ::selection 不得改选区前景色（当前 ${fg ? `color: ${fg.val}` : '继承'}）`);

    // G4 回滚落点文件里的 caret-color 声明只许身份绿
    for (const [file, src] of [['inputSurface.css', inputSurface], ['settingsRows.css', settingsRows]]) {
      for (const b of blocks(src)) {
        const v = decl(b.body, 'caret-color');
        if (!v) continue;
        check('G4', GREEN_RE.test(v), `${file} ${b.sel} caret-color=${v}（必须为身份绿）`);
      }
    }

    // G5 我方绿泡选中态（2026-12-23 报障修复：作用域规则钉死，防再回退成同色自染）
    const selSels = (b) => b.sel.split(',').map((s) => s.trim());
    const OURS_SEL_SET = [
      '.bubble::selection', '.bubble ::selection',
      '.dropbox-msg .dropbox-msg-bubble::selection', '.dropbox-msg .dropbox-msg-bubble ::selection',
    ];
    const ROLE_SEL_SET = ['.theirs', '.ai', '.peer', '.injected']
      .flatMap((r) => [`.bubble${r}::selection`, `.bubble${r} ::selection`]);
    const oursBlock = baseBlocks.find((b) =>
      selSels(b).length >= OURS_SEL_SET.length && OURS_SEL_SET.every((s) => selSels(b).includes(s)));
    check('G5a', !!oursBlock
      && decl(oursBlock.body, 'background') === 'var(--nf-bub-ours-ink)'
      && decl(oursBlock.body, 'color') === 'var(--color-bubble-user)',
      `base.css 我方绿泡 ::selection 必须反转气泡令牌对 background: var(--nf-bub-ours-ink) + color: var(--color-bubble-user)（当前 ${oursBlock ? `${decl(oursBlock.body, 'background')} / ${decl(oursBlock.body, 'color')}` : '缺失'}）`);
    const restoreBlock = baseBlocks.find((b) =>
      selSels(b).length >= ROLE_SEL_SET.length && ROLE_SEL_SET.every((s) => selSels(b).includes(s)));
    const restoreDecls = restoreBlock ? allDecls(restoreBlock.body) : [];
    const restoreBg = restoreDecls.filter((d) => d.prop === 'background' || d.prop === 'background-color');
    const restoreEff = restoreBg.length ? restoreBg[restoreBg.length - 1].val : null;
    const restoreFb = restoreBg.slice(0, -1).map((d) => d.val);
    const restoreColor = restoreDecls.find((d) => d.prop === 'color');
    check('G5b', !!restoreBlock && !!restoreEff && SEL_TINT_RE.test(restoreEff)
      && restoreFb.every((v) => SEL_FALLBACK_RE.test(v))
      && !!restoreColor && restoreColor.val === 'inherit',
      `base.css 白/染色角色 ::selection 必须恢复裁定 C 浅绿 42% 并 color: inherit（当前 ${restoreBlock ? `${restoreEff || '缺失'} / ${restoreColor ? restoreColor.val : '无color'}` : '缺失'}）`);
  } catch (e) {
    return { ok: false, envError: true, error: String(e && e.message || e), pass, failures };
  }

  return { ok: failures.length === 0, envError: false, pass, failures };
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();
if (isMain) {
  const rootArg = (process.argv.slice(2).find((a) => a.startsWith('--root=')) || '').slice('--root='.length);
  const res = runCaretSelectionGreenAudit(rootArg ? resolve(rootArg) : ROOT);
  if (res.envError) {
    console.error(`caret-selection-green: ERROR — ${res.error}`);
    process.exit(2);
  }
  for (const p of res.pass) console.log(`PASS ${p}`);
  for (const f of res.failures) console.log(`FAIL ${f}`);
  if (!res.ok) {
    console.log(`\ncaret-selection-green: RED — ${res.failures.length} violation(s)`);
    process.exit(1);
  }
  console.log(`\ncaret-selection-green: PASS (${res.pass.length} checks)`);
}
