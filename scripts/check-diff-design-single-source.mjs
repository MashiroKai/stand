#!/usr/bin/env node
// check-diff-design-single-source.mjs — 差异面设计单源闸（2026-12-16）
//
// 作者原话（2026-12-16 10:21，网页控制台）：
//   「diff edit 怎么自己造轮子 我们不是已经有做好的 diff 设计了吗 做成自动化检查
//     不允许第二种设计」
//
// 背景：#4963（Canvas Ask → 绑定临时会话）新增 `diff_edit` 内联审阅
// （js/diffEditReview.js + css/boundDoc.css 的 `.nf-de-*` 族），自画了一套
// 差异行 DOM / 增删色 / 符号标记 / 字族字号，没有复用仓库既有的差异设计单源：
//
//   单源 A（审阅 / 阅读面共享组件）= js/diffView/index.js 的 mountDiff()
//     · 组件本体：js/diffView/{index,shell,theme,cmLoader,unifiedDiff}.js
//     · 样式/令牌：css/diffView.css 的 .nf-dv / .nf-diff-* 规则 +
//       css/stand-tokens.css 的 --nf-dv-* 族（增删底/字/边/按钮语义 token）
//     · 既有消费面：js/askEditReview.js（canvas ask 改文件审阅）、
//       js/diffCanvas.js（delegate diff 阅读面）
//   单源 B（纯 HTML 差异行）= js/diffRender.js 的 renderDiffHtml()/diffRowHtml()
//     · 既有消费面：js/diffView.js（Flow Map 节点详情变更文件）、
//       js/diffView/unifiedDiff.js 的 classifyDiffLine 复用
//
// 本闸把「不允许第二种 diff 设计」钉成机械判据（扫描前剥注释，避免注释举例误报）：
//   S1 单源在场：共享组件 mountDiff 与文档流内联差异助手 inlineDiffClass 导出、
//      token 族声明（含 C 形态 --nf-dv-add-fg / --nf-dv-del-fg）、diffView.css 的
//      差异行与文档流内联高亮规则引用 --nf-dv-*（而不是写死色值）。
//   S2 所有差异消费面必须经由既定单源：
//       · js/diffEditReview.js（C · 文档流批注）必须 import 并调用 inlineDiffClass
//         （来自 ./diffRender.js，内联增删类名单源）；
//       · js/askEditReview.js、js/diffCanvas.js 必须 import 并调用 mountDiff
//         （来自 ./diffView/index.js）；
//       · js/diffView.js 必须走 renderFileChangesHtml（来自 ./diffRender.js）。
//   S3 禁止第二套差异行 DOM/class 实现：除单源模块（js/diffRender.js 与
//      js/diffView/**）外，任何 JS 不得构造差异行/增删块/内联高亮类名
//      （如 nf-de-line*、nf-de-block*、nf-dv-inline-*、任意
//      *diff-(line|row|add|del|hunk|ctx)* 自造类）。
//   S4 禁止第二套差异样式：除 css/diffView.css 与 css/stand-tokens.css 外，任何
//      CSS 不得定义差异行/增删块/内联高亮选择器（如 .nf-de-line-del /
//      .nf-de-line-add / .nf-de-block / .nf-diff-add / .nf-dv-inline-* /
//      .diff-line-* 等）。
//   S5 差异消费面 JS 零硬编色值字面量（颜色只许来自 --nf-dv-* / --ds-* token 单源）。
//
// 用法：node scripts/check-diff-design-single-source.mjs [--json] [--root=<dir>]
// 退出码：0 = 绿；1 = 红（存在第二套差异设计）；2 = 环境错误。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = (() => {
  try { return fileURLToPath(new URL('.', import.meta.url)); } catch { return resolve('scripts'); }
})();
export const DEFAULT_ROOT = resolve(SCRIPT_DIR, '..');

const JS_REL = 'src/main/resources/web/js';
const CSS_REL = 'src/main/resources/web/css';

/** 既定单源 JS 模块（允许出现既定差异类名/渲染函数）。 */
export const CANONICAL_JS = new Set([
  'diffRender.js',
  'diffView/index.js',
  'diffView/shell.js',
  'diffView/theme.js',
  'diffView/unifiedDiff.js',
  'diffView/cmLoader.js',
]);

/** 既定单源 CSS（差异令牌与组件样式唯一落点）。 */
export const CANONICAL_CSS = new Set(['diffView.css', 'stand-tokens.css']);

/** 存量登记（非新批自造，逐条带理由）：这些文件在 #4963 之前就存在，
 *  属于「工具输出 diff」HTML 产线（utils.formatDiff 的 .diff-line/.diff-add/
 *  .diff-del）或 delegate 卡 +/− 统计色（nf-dc-diff-add/del，不是 diff 行
 *  渲染器）。不在本批范围内改写；新文件/新类名一律不得再登记——新增登记 =
 *  第二套设计，必须复用既定单源。 */
export const LEGACY_DIFF_FILES = {
  'js/utils.js': 'tool-card/perm-detail HTML diff producer (formatDiff .diff-line/.diff-add/.diff-del)',
  'js/permDetail.js': 'perm-detail consumer of utils.formatDiff .diff-line rows',
  'js/delegateCard.js': 'delegate card +/− stat counters (.nf-dc-diff-add/del), not diff rows',
  'js/bgAgentPopup.js': 'bg agent popup +/− stat counters (.nf-dc-diff-add/del), not diff rows',
  'css/design-system.css': 'tool-card .diff-line/.diff-add/.diff-del styles (formatDiff)',
  'css/chat.css': 'perm-realdiff .diff-line/.diff-add/.diff-del styles (formatDiff)',
  'css/botMode.css': 'delegate card +/− stat color styles (.nf-dc-diff-add/del)',
};

/** 差异面消费方 → 必须接入的单源符号（import 源 + 调用符号）。 */
export const REQUIRED_CONSUMERS = [
  { rel: 'diffEditReview.js', from: './diffRender.js', importSym: 'inlineDiffClass', call: 'inlineDiffClass' },
  { rel: 'askEditReview.js', from: './diffView/index.js', importSym: 'mountDiff', call: 'mountDiff' },
  { rel: 'diffCanvas.js', from: './diffView/index.js', importSym: 'mountDiff', call: 'mountDiff' },
  { rel: 'diffView.js', from: './diffRender.js', importSym: 'renderFileChangesHtml', call: 'renderFileChangesHtml' },
];

/** 单源必须提供的 token（缺一个就意味着消费面会退回写死色值）。 */
export const REQUIRED_TOKENS = [
  '--nf-dv-bg', '--nf-dv-fg', '--nf-dv-border',
  '--nf-dv-add-bg', '--nf-dv-del-bg', '--nf-dv-add-fg', '--nf-dv-del-fg',
  '--nf-dv-hunk-bg', '--nf-dv-accept-fg', '--nf-dv-reject-fg',
];

/** 第二套差异类名特征：
 *  ① 本次违规引入的 `.nf-de-*` 差异行/块族（line/lines/block/btn…）；
 *  ② 任意 *diff-(line|row|add|del|hunk|ctx|meta)* 自造类（包括复制单源类名
 *     但绕过单源模块手工拼 DOM 的情形）。 */
const RETIRED_DE_CLASS_RE = /\bnf-de-(?:line|lines|block|block-head|block-title|block-actions|btn)(?:-[a-z0-9]+)*\b/gi;
const SECOND_DIFF_CLASS_RE = /(?:^|[^a-z0-9_-])(?:[a-z][a-z0-9]*-)*diff(?:-[a-z0-9]+)*-(?:line|lines|row|rows|hunk|ctx|add|del|added|removed|meta)(?:-[a-z0-9]+)*\b/gi;
/** C 形态（文档流原位高亮）共享类族：唯一落点 = js/diffRender.js inlineDiffClass()
 *  + css/diffView.css；其他 JS/CSS 直接出现类名即第二套实现。 */
const INLINE_DIFF_CLASS_RE = /\bnf-dv-inline(?:-[a-z0-9]+)*\b/gi;
const COLOR_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)/g;

const stripJsComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(Math.max(0, m.length - p1.length)));
const stripCssComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

function walkFiles(dir, ext, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, ext, out);
    else if (ent.isFile() && ent.name.endsWith(ext)) out.push(full);
  }
  return out;
}

const relPosix = (root, file) => relative(root, file).split('\\').join('/');

function lineOf(src, index) {
  return src.slice(0, index).split('\n').length;
}

function scanClassMatches(src, re, file, kind, errors) {
  re.lastIndex = 0;
  for (const m of src.matchAll(re)) {
    errors.push(`${kind} ${file}:${lineOf(src, m.index)} 出现第二套差异类名「${m[0].trim()}」——必须复用既定单源（js/diffView mountDiff 或 js/diffRender.js）`);
  }
}

export function runDiffDesignSingleSourceAudit(rootDir = DEFAULT_ROOT) {
  const errors = [];
  const assert = (cond, msg) => { if (!cond) errors.push(msg); };
  const read = (rel) => readFileSync(join(rootDir, rel), 'utf8');
  const exists = (rel) => existsSync(join(rootDir, rel));

  // ── S1 单源在场 ──────────────────────────────────────────────────────────
  assert(exists(`${JS_REL}/diffView/index.js`), `S1 单源缺失 ${JS_REL}/diffView/index.js`);
  assert(exists(`${JS_REL}/diffRender.js`), `S1 单源缺失 ${JS_REL}/diffRender.js`);
  assert(exists(`${CSS_REL}/diffView.css`), `S1 单源缺失 ${CSS_REL}/diffView.css`);
  assert(exists(`${CSS_REL}/stand-tokens.css`), `S1 单源缺失 ${CSS_REL}/stand-tokens.css`);

  if (exists(`${JS_REL}/diffView/index.js`)) {
    const src = stripJsComments(read(`${JS_REL}/diffView/index.js`));
    assert(/export\s+async\s+function\s+mountDiff\s*\(/.test(src) || /export\s+function\s+mountDiff\s*\(/.test(src),
      'S1 js/diffView/index.js 未导出共享差异组件 mountDiff');
  }
  if (exists(`${JS_REL}/diffRender.js`)) {
    const src = stripJsComments(read(`${JS_REL}/diffRender.js`));
    assert(/export\s+function\s+inlineDiffClass\s*\(/.test(src),
      'S1 js/diffRender.js 未导出文档流内联差异类名单源 inlineDiffClass');
  }
  if (exists(`${CSS_REL}/diffView.css`)) {
    const css = stripCssComments(read(`${CSS_REL}/diffView.css`));
    for (const cls of [
      '.nf-dv', '.nf-diff-add', '.nf-diff-del', '.nf-diff-hunk',
      '.nf-dv-inline-add', '.nf-dv-inline-del',
    ]) {
      assert(css.includes(cls), `S1 css/diffView.css 缺少既定差异样式 ${cls}`);
    }
    assert(/var\(--nf-dv-add-bg\)/.test(css) && /var\(--nf-dv-del-bg\)/.test(css)
      && /var\(--nf-dv-hunk-bg\)/.test(css),
    'S1 css/diffView.css 的增删/hunk 样式必须消费 --nf-dv-* token');
    assert(/var\(--nf-dv-add-fg\)/.test(css) && /var\(--nf-dv-del-fg\)/.test(css),
      'S1 css/diffView.css 的文档流内联高亮必须消费 --nf-dv-add-fg / --nf-dv-del-fg token');
  }
  if (exists(`${CSS_REL}/stand-tokens.css`)) {
    const tokens = stripCssComments(read(`${CSS_REL}/stand-tokens.css`));
    for (const tok of REQUIRED_TOKENS) {
      assert(new RegExp(`${tok}\\s*:`).test(tokens), `S1 css/stand-tokens.css 缺少差异 token ${tok}`);
    }
  }

  // ── S2 差异消费面必须经既定单源 ─────────────────────────────────────────
  for (const c of REQUIRED_CONSUMERS) {
    const rel = `${JS_REL}/${c.rel}`;
    if (!exists(rel)) { errors.push(`S2 差异消费面缺失 ${rel}`); continue; }
    const src = stripJsComments(read(rel));
    const importRe = new RegExp(`import\\s*\\{[^}]*\\b${c.importSym}\\b[^}]*\\}\\s*from\\s*['"]${c.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`);
    assert(importRe.test(src),
      `S2 js/${c.rel} 未经由既定单源 ${c.from} 导入 ${c.importSym}`);
    assert(new RegExp(`\\b${c.call}\\s*\\(`).test(src),
      `S2 js/${c.rel} 未调用既定单源 ${c.call}()`);
  }

  // ── S3 JS 侧禁止自造第二套差异行/类 ─────────────────────────────────────
  const jsRoot = join(rootDir, JS_REL);
  const jsFiles = walkFiles(jsRoot, '.js');
  for (const file of jsFiles) {
    const rel = relPosix(jsRoot, file);
    if (CANONICAL_JS.has(rel) || LEGACY_DIFF_FILES[`js/${rel}`]) continue;
    const src = stripJsComments(readFileSync(file, 'utf8'));
    scanClassMatches(src, RETIRED_DE_CLASS_RE, `js/${rel}`, 'S3', errors);
    scanClassMatches(src, SECOND_DIFF_CLASS_RE, `js/${rel}`, 'S3', errors);
    scanClassMatches(src, INLINE_DIFF_CLASS_RE, `js/${rel}`, 'S3', errors);
  }

  // ── S4 CSS 侧禁止定义第二套差异行样式 ──────────────────────────────────
  const cssRoot = join(rootDir, CSS_REL);
  const cssFiles = walkFiles(cssRoot, '.css');
  for (const file of cssFiles) {
    const rel = relPosix(cssRoot, file);
    if (CANONICAL_CSS.has(rel) || LEGACY_DIFF_FILES[`css/${rel}`]) continue;
    const css = stripCssComments(readFileSync(file, 'utf8'));
    const ruleRe = /([^{}]+)\{/g;
    for (const m of css.matchAll(ruleRe)) {
      const selector = m[1].trim();
      if (!selector || selector.startsWith('@')) continue;
      RETIRED_DE_CLASS_RE.lastIndex = 0;
      SECOND_DIFF_CLASS_RE.lastIndex = 0;
      INLINE_DIFF_CLASS_RE.lastIndex = 0;
      const hit = selector.match(RETIRED_DE_CLASS_RE) || selector.match(SECOND_DIFF_CLASS_RE)
        || selector.match(INLINE_DIFF_CLASS_RE);
      if (hit) {
        errors.push(`S4 css/${rel}:${lineOf(css, m.index)} 定义第二套差异样式选择器「${selector.slice(0, 100)}」命中「${hit[0]}」——差异行/内联高亮样式只许在 css/diffView.css（token 只许 css/stand-tokens.css）`);
      }
    }
  }

  // ── S5 差异消费面 JS 零硬编色值字面量 ───────────────────────────────────
  for (const c of REQUIRED_CONSUMERS) {
    const rel = `${JS_REL}/${c.rel}`;
    if (!exists(rel)) continue;
    const src = stripJsComments(read(rel));
    COLOR_LITERAL_RE.lastIndex = 0;
    for (const m of src.matchAll(COLOR_LITERAL_RE)) {
      errors.push(`S5 js/${c.rel}:${lineOf(src, m.index)} 硬编色值字面量「${m[0]}」——差异颜色必须走 --nf-dv-* / --ds-* token`);
    }
  }

  return { ok: errors.length === 0, errors, checkedJs: jsFiles.length, checkedCss: cssFiles.length };
}

function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const rootArg = argv.find((a) => a.startsWith('--root='));
  const rootDir = rootArg ? resolve(rootArg.slice('--root='.length)) : DEFAULT_ROOT;
  if (!existsSync(join(rootDir, JS_REL))) {
    console.error(`diff-design-single-source: environment error — ${join(rootDir, JS_REL)} not found`);
    process.exit(2);
  }
  const res = runDiffDesignSingleSourceAudit(rootDir);
  if (json) {
    console.log(JSON.stringify({ root: rootDir, ...res }, null, 2));
  } else if (res.ok) {
    console.log(`diff-design-single-source: PASS — ${res.checkedJs} JS / ${res.checkedCss} CSS scanned; all diff faces reuse js/diffView mountDiff or js/diffRender.js, zero second diff design`);
  } else {
    console.error(`diff-design-single-source: FAIL — ${res.errors.length} violation(s)（单源 = js/diffView/index.js mountDiff + js/diffRender.js + css/diffView.css + css/stand-tokens.css --nf-dv-*）:`);
    for (const e of res.errors) console.error(`  ${e}`);
  }
  process.exit(res.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
