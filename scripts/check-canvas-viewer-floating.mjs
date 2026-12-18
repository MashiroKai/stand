#!/usr/bin/env node
// check-canvas-viewer-floating.mjs — Canvas 悬浮按钮设计闸（静态腿）
//
// 单源正文 = design-language/references/frontend/panel-spec.md §3.3「Canvas 悬浮按钮」
// （2026-12-18 作者回滚令：悬浮按钮浮在内容上方，内容容器全幅、内容从按钮下方穿过）。
//
// 判据（F1–F5）：
//   F1  JS 给 `pane` 挂 `.canvas-viewer-safe-top/-bottom` 必须同次 add 带 `'scrollable'`
//       （pane 自身即滚动容器）；HTML/URL 等内层滚动的内容面禁挂（否则被垫出占位带）。
//   F2  通用 `.canvas-viewer-safe-top/-bottom` CSS 规则必须带 `:not(.canvas-tab-pane)`
//       （或限定在具体自滚容器类上，如 `.canvas-md-scroll` / `.pdf-pages` / `.takeover-viewport`）。
//   F3  `.takeover-viewer` 本体、`body.mobile-layer` 下的 `.canvas-tab-pane[data-type="url"]`、
//       以及非 `.scrollable` 的 `.canvas-tab-pane` 禁声明非零 padding-top/padding-bottom
//       （唯一例外 = 桌面 URL 页签在流地址栏净空 `.canvas-tab-pane[data-type="url"]` 单条）。
//   F4  HTML 查看器必须保留文档内让位接线：`htmlSafeAreaCSS` + `id="nf-mobile-clearance"` +
//       `observeCanvasSafeArea`（iframe 文档内部 body padding/scroll-padding 随内容滚动）。
//   F5  规范正文 §3.3 必须存在（标准与判据同生共死）。
//
// 本闸是**硬闸**，不设已知违规/豁免台账（回归形不得登记豁免）。
// 用法：node scripts/check-canvas-viewer-floating.mjs [--json] [--root=<dir>] [--web=<dir>]
// 退出码：0 = 绿；1 = 红；2 = 环境错误（web 树/规范正文缺失）。
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDesignSpec, specMissingMessage } from './lib/design-spec-source.mjs';

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const argVal = (name) => (argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3);
const ROOT_OVERRIDE = argVal('root');
const ROOT = ROOT_OVERRIDE ? resolve(ROOT_OVERRIDE) : fileURLToPath(new URL('..', import.meta.url));
const WEB_OVERRIDE = argVal('web');
const WEB = WEB_OVERRIDE ? resolve(WEB_OVERRIDE) : join(ROOT, 'src', 'main', 'resources', 'web');
const JS_DIR = join(WEB, 'js');
const CSS_DIR = join(WEB, 'css');

if (!existsSync(JS_DIR) || !existsSync(CSS_DIR)) {
  console.error(`canvas-viewer-floating: web 树缺失（期望 ${WEB}/js 与 /css）`);
  process.exit(2);
}

const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));

function walk(dir, ext, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'vendor' && e.name !== 'node_modules') walk(p, ext, out);
    } else if (e.name.endsWith(ext)) {
      out.push(p);
    }
  }
  return out;
}

/** Minimal CSS rule walker (repo convention: no CSS parser dependency is vendored). */
function* walkRules(source) {
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf('{', i);
    if (open === -1) break;
    const close = source.indexOf('}', open + 1);
    if (close === -1) break;
    const selector = source.slice(i, open).replace(/\s+/g, ' ').trim();
    const body = source.slice(open + 1, close);
    if (selector && !body.includes('{')) {
      const clean = selector.replace(/^[;{}]*\s*/, '');
      if (!clean.startsWith('@') && !/^(from|to|\d+(?:\.\d+)?%)$/.test(clean)) {
        yield { selector: clean, body, line: source.slice(0, open).split('\n').length };
      }
      i = close + 1;
    } else {
      i = open + 1;
    }
  }
}

const decls = (body) => [...body.matchAll(/(?:^|;)\s*([a-z-]+)\s*:\s*([^;]+)/gi)]
  .map((m) => ({ prop: m[1].toLowerCase(), value: m[2].replace(/\s+/g, ' ').trim() }));

const isZero = (v) => /^(?:0(?:px|em|rem|%)?|none|initial|unset|normal)$/i.test(String(v || '').trim());
const isNonZeroPad = (prop, value) => {
  if (prop === 'padding-top' || prop === 'padding-bottom') return !isZero(value);
  if (prop === 'padding') {
    const parts = String(value).split(/\s+(?![^(]*\))/);
    if (parts.length === 1) return !isZero(parts[0]);
    // top / right / bottom / left (or top-bottom / left-right shorthand)
    if (parts.length === 2) return !isZero(parts[0]) || !isZero(parts[1]);
    return !isZero(parts[0]) || !isZero(parts[2]);
  }
  return false;
};

/** Split a selector on top-level commas (parenthesis-aware). */
function splitTopLevel(sel, sep = ',') {
  const parts = [];
  let depth = 0; let cur = '';
  for (const ch of sel) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** Split one selector part on top-level combinators to get compound subjects. */
/** Strip functional pseudo-classes (:not(...) / :has(...) / :is(...)) from a compound. */
function stripFunctionalPseudos(compound) {
  let out = '';
  let i = 0;
  while (i < compound.length) {
    const m = /^:(?:not|has|is|where)\(/i.exec(compound.slice(i));
    if (m) {
      let depth = 0; let j = i + m[0].length - 1;
      for (; j < compound.length; j++) {
        if (compound[j] === '(') depth++;
        else if (compound[j] === ')') { depth--; if (depth === 0) break; }
      }
      i = j + 1;
    } else {
      out += compound[i++];
    }
  }
  return out;
}

function compoundsOf(part) {
  const out = [];
  let depth = 0; let cur = '';
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s>+~]/.test(ch)) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const violations = [];
const add = (rule, file, line, detail) => violations.push({ rule, file, line, detail });

// ── F1: JS pane safe-class guards ───────────────────────────────────────────
const jsFiles = walk(JS_DIR, '.js');
const jsLineIndex = (src, idx) => src.slice(0, idx).split('\n').length;
for (const file of jsFiles) {
  const rel = relative(WEB, file).split('\\').join('/');
  const raw = readFileSync(file, 'utf8');
  const src = stripComments(raw);
  const re = /\b([A-Za-z_$][\w$]*)\.classList\.add\(\s*([^)]*)\)/g;
  let m;
  while ((m = re.exec(src))) {
    const target = m[1];
    const args = m[2];
    if (!/canvas-viewer-safe-(?:top|bottom)/.test(args)) continue;
    if (/\bpane\b/i.test(target) && !/['"]scrollable['"]/.test(args)) {
      add('F1', rel, jsLineIndex(src, m.index), `${target}.classList.add(${args.trim()}) 未带 'scrollable'（内层滚动的内容 pane 禁挂安全区类）`);
    }
  }
}

// ── F2/F3: CSS rules ────────────────────────────────────────────────────────
const cssFiles = walk(CSS_DIR, '.css');
for (const file of cssFiles) {
  const rel = relative(WEB, file).split('\\').join('/');
  const src = stripComments(readFileSync(file, 'utf8'));
  for (const r of walkRules(src)) {
    const parts = splitTopLevel(r.selector, ',');
    // F2: generic safe-area selectors must exclude .canvas-tab-pane
    for (const part of parts) {
      const safeRe = /\.canvas-viewer-safe-(?:top|bottom)\b/g;
      let sm;
      while ((sm = safeRe.exec(part))) {
        const prev = part[sm.index - 1] || '';
        const scopedToScrollClass = /[A-Za-z0-9_-]/.test(prev); // `.canvas-md-scroll.canvas-viewer-safe-top`
        if (scopedToScrollClass) continue;
        if (!/:not\(\.canvas-tab-pane\)/.test(part)) {
          add('F2', rel, r.line, `通用规则未排除 .canvas-tab-pane：${part}`);
          break;
        }
      }
    }
    // F3: pane / takeover-viewer reserved bands
    const d = decls(r.body);
    const padDecls = d.filter((x) => isNonZeroPad(x.prop, x.value));
    if (padDecls.length === 0) continue;
    for (const part of parts) {
      const compounds = compoundsOf(part);
      const subject = compounds[compounds.length - 1] || '';
      const bare = stripFunctionalPseudos(subject);
      const hasMobileLayer = /body\.mobile-layer/.test(part);
      const isUrlPane = /\.canvas-tab-pane\[data-type=["']url["']\]/.test(bare);
      const isDiffModePane = /\[data-diff-mode/.test(bare);
      const isPane = /\.canvas-tab-pane(?![\w-])/.test(bare) && !/scrollable/.test(bare) && !isDiffModePane;
      const isTakeoverRoot = /\.takeover-viewer(?:$|[\[.:])/.test(bare) && !/\.canvas-url-stream-host\.takeover-viewer/.test(bare);

      if (isTakeoverRoot) {
        add('F3', rel, r.line, `.takeover-viewer 本体声明占位带 padding（${padDecls.map((x) => `${x.prop}:${x.value}`).join('; ')}）——初态让位归内层滚动容器`);
      } else if (isPane) {
        // Allowed single exception: desktop URL tab bar clearance (in-flow bar).
        const desktopUrlException = isUrlPane && !hasMobileLayer;
        if (!desktopUrlException) {
          add('F3', rel, r.line, `.canvas-tab-pane 声明占位带 padding（${padDecls.map((x) => `${x.prop}:${x.value}`).join('; ')}）subject=${subject}`);
        }
      }
    }
  }
}

// ── F4: HTML viewer in-document clearance wiring ────────────────────────────
const htmlJs = join(JS_DIR, 'viewers', 'html.js');
if (!existsSync(htmlJs)) {
  add('F4', 'js/viewers/html.js', 0, '文件缺失');
} else {
  const src = stripComments(readFileSync(htmlJs, 'utf8'));
  for (const token of ['htmlSafeAreaCSS', 'nf-mobile-clearance', 'observeCanvasSafeArea']) {
    if (!src.includes(token)) {
      add('F4', 'js/viewers/html.js', 0, `缺文档内让位接线 token：${token}`);
    }
  }
}

// ── F5: standard section present ────────────────────────────────────────────
const specFile = resolveDesignSpec('references/frontend/panel-spec.md', argv);
if (!specFile) {
  console.error(`canvas-viewer-floating: ${specMissingMessage('references/frontend/panel-spec.md')}`);
  process.exit(2);
}
{
  const specText = readFileSync(specFile, 'utf8');
  if (!/###\s*3\.3\s*Canvas 悬浮按钮/.test(specText)) {
    add('F5', 'design-language/references/frontend/panel-spec.md', 0, '缺 §3.3「Canvas 悬浮按钮」标准条文');
  }
}

const rules = ['F1', 'F2', 'F3', 'F4', 'F5'];
const summary = Object.fromEntries(rules.map((r) => [r, violations.filter((v) => v.rule === r)]));
if (JSON_OUT) {
  console.log(JSON.stringify({ root: ROOT, web: WEB, ok: violations.length === 0, summary, violations }, null, 2));
} else {
  console.log(`canvas-viewer-floating: root=${ROOT} web=${WEB} (js=${jsFiles.length}, css=${cssFiles.length})`);
  for (const r of rules) {
    const vs = summary[r];
    if (vs.length === 0) {
      console.log(`PASS  ${r}`);
    } else {
      console.log(`FAIL  ${r} (${vs.length})`);
      for (const v of vs.slice(0, 20)) console.log(`        ${v.file}:${v.line}  ${v.detail}`);
      if (vs.length > 20) console.log(`        … 另有 ${vs.length - 20} 条`);
    }
  }
  console.log(`\n=== ${violations.length === 0 ? 'PASS' : 'FAIL'} · ${violations.length} 违规 ===`);
}
process.exit(violations.length === 0 ? 0 : 1);
