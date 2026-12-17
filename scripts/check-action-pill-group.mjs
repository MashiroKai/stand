#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const REGISTERED_PILL_GROUP_CLASSES = [
  'ui-pill-group',
  'action-pill-group',
  'bot-topbar-pill',
  'header-actions-pill',
  'stand-fab-group',
  'canvas-zoom-bar',
  'ta-pill',
];

const EXEMPT_CONTAINER_PATTERNS = [
  /\bmodal-actions\b/,
  /\bmemory-modal-actions\b/,
  /\brules-modal-actions\b/,
  /\bcfg-modal-actions\b/,
  /\bmig-modal-actions\b/,
  /\bactivity-bar\b/,
  /\bmobile-dock\b/,
  /\bbg-row-actions\b/,
  /\bds-btn-row\b/,
  /\bdaemon-actions\b/,
  /\binput-bar\b/,
  /\bdropbox-input-bar\b/,
  /\bmail-toolbar\b/,
  /\bnf-findbar\b/,
  /\blt-toolbar\b/,
  /\bnf-dv-subbar-nav\b/,
  /\bepub-reader-nav\b/,
  /\bepub-anno-bar\b/,
  /\bnf-boot-card-actions\b/,
  /\bsocial-card-actions\b/,
];

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function hasRegisteredPillClass(classAttr) {
  return REGISTERED_PILL_GROUP_CLASSES.some((cls) => new RegExp(`\\b${cls}\\b`).test(classAttr));
}

function isExemptContainer(classAttr) {
  return EXEMPT_CONTAINER_PATTERNS.some((re) => re.test(classAttr));
}

// 单钮族（自带 40px 几何/毛玻璃底/描边/投影）：胶囊组成员与面板头动作槽成员不得兼挂，
// 否则把胶囊打散为散装独立圆钮（ui-kit-spec §1.7 / action-pill-group-spec §1 /
// capture-transport-spec §7 C1）。
const SINGLE_FAB_CLASSES = ['g2-fab', 'stand-fab', 'ui-fab'];

function classTokens(classAttr) {
  return String(classAttr || '').split(/\s+/).filter(Boolean);
}

function hasAnyClassToken(classAttr, tokens) {
  const set = new Set(classTokens(classAttr));
  return tokens.some((t) => set.has(t));
}

function classAttrOf(openTag) {
  const m = openTag.match(/\bclass\s*=\s*(["'])([^"']*)\1/);
  return m ? m[2] : '';
}

function buttonTagsIn(fragment) {
  return [...fragment.matchAll(/<button\b[^>]*>/gi)].map((m) => m[0]);
}

/** 提取指定标签、class 命中 predicate 的元素块（按同名标签深度配对，容忍嵌套）。 */
function extractTagBlocks(src, tagName, predicate) {
  const blocks = [];
  const openRe = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  let m;
  while ((m = openRe.exec(src))) {
    const openTag = m[0];
    const cls = openTag.match(/\bclass\s*=\s*(["'])([^"']*)\1/);
    if (!cls) continue;
    if (!predicate(cls[2], openTag)) continue;
    const bodyStart = openRe.lastIndex;
    let depth = 1;
    let end = -1;
    const tokenRe = new RegExp(`<${tagName}\\b[^>]*>|</${tagName}\\s*>`, 'gi');
    tokenRe.lastIndex = bodyStart;
    let tm;
    while ((tm = tokenRe.exec(src))) {
      if (/^<\//.test(tm[0])) {
        depth -= 1;
        if (depth === 0) { end = tm.index; break; }
      } else {
        depth += 1;
      }
    }
    if (end < 0) continue;
    blocks.push({ openTag, classAttr: cls[2], body: src.slice(bodyStart, end) });
    openRe.lastIndex = end;
  }
  return blocks;
}

/**
 * HTML/JS 模板通用扫描（C1）：
 *  (G1) `.panel-header` 槽内 >= 2 颗按钮必须包在已登记胶囊容器内，成员不得挂单钮族类；
 *  (G2) 已登记胶囊容器成员不得兼挂 `.g2-fab` / `.stand-fab` / `.ui-fab`。
 */
function scanMarkupSource(rel, src, errors) {
  for (const block of extractTagBlocks(src, 'div', (cls) => classTokens(cls).includes('panel-header'))) {
    const buttons = buttonTagsIn(block.body);
    if (buttons.length >= 2) {
      const pillBlocks = [
        ...extractTagBlocks(block.body, 'div', hasRegisteredPillClass),
        ...extractTagBlocks(block.body, 'span', hasRegisteredPillClass),
      ];
      const pillButtons = pillBlocks.flatMap((pb) => buttonTagsIn(pb.body));
      if (pillButtons.length < buttons.length) {
        errors.push(`${rel}: .panel-header with ${buttons.length} buttons must wrap its action buttons in a registered pill-group container (e.g. .header-actions-pill / .ui-pill-group)`);
      }
    }
    for (const btn of buttons) {
      const cls = classAttrOf(btn);
      if (hasAnyClassToken(cls, SINGLE_FAB_CLASSES)) {
        errors.push(`${rel}: .panel-header button must not carry single-button family class (${SINGLE_FAB_CLASSES.join('/')}): "${cls}"`);
      }
    }
  }
  for (const tag of ['div', 'span', 'section']) {
    for (const block of extractTagBlocks(src, tag, hasRegisteredPillClass)) {
      for (const btn of buttonTagsIn(block.body)) {
        const cls = classAttrOf(btn);
        if (hasAnyClassToken(cls, SINGLE_FAB_CLASSES)) {
          errors.push(`${rel}: pill-group member button must not carry single-button family class (${SINGLE_FAB_CLASSES.join('/')}): "${cls}"`);
        }
      }
    }
  }
}

/**
 * capture-transport-spec §7 静态可判项（C2/C3/C4 源码模板 + C5 字面量色）；
 * 文件不存在（测试夹具）时跳过。运行期行为/几何由 tests/recording-panel-ui.spec.mjs 断言。
 */
function scanCaptureTransport(rootDir, errors) {
  const sidebarRel = 'src/main/resources/web/js/recording/recordingSidebar.js';
  const cssRel = 'src/main/resources/web/css/recordingPanel.css';
  const sidebarPath = path.join(rootDir, sidebarRel);
  const cssPath = path.join(rootDir, cssRel);
  if (fs.existsSync(sidebarPath)) {
    const src = fs.readFileSync(sidebarPath, 'utf8');
    for (const kind of ['stop', 'cancel']) {
      const n = (src.match(new RegExp(`data-rec-capture="${kind}"`, 'g')) || []).length;
      if (n !== 1) errors.push(`${sidebarRel}: capture action data-rec-capture="${kind}" must appear exactly once (found ${n})`);
    }
    for (const kind of ['pause', 'resume']) {
      const n = (src.match(new RegExp(`data-rec-capture="${kind}"`, 'g')) || []).length;
      if (n !== 0) errors.push(`${sidebarRel}: capture bar must not contain data-rec-capture="${kind}" (pause/resume belong to the top toggle)`);
    }
    const stopBtn = src.match(/<button\b[^>]*data-rec-capture="stop"[^>]*>/);
    if (!stopBtn) {
      errors.push(`${sidebarRel}: missing capture stop button`);
    } else {
      const tokens = classTokens(classAttrOf(stopBtn[0]));
      if (!tokens.includes('ds-btn-row__item--icon') || !tokens.includes('ds-btn-row__item--primary')) {
        errors.push(`${sidebarRel}: capture stop button must carry ds-btn-row__item--icon + ds-btn-row__item--primary`);
      }
    }
    const cancelBtn = src.match(/<button\b[^>]*data-rec-capture="cancel"[^>]*>/);
    if (!cancelBtn) {
      errors.push(`${sidebarRel}: missing capture cancel button`);
    } else {
      const tokens = classTokens(classAttrOf(cancelBtn[0]));
      if (tokens.includes('ds-btn-row__item--icon') || tokens.includes('ds-btn-row__item--primary')) {
        errors.push(`${sidebarRel}: capture cancel button must be a plain text .ds-btn-row__item (no --icon/--primary)`);
      }
    }
    if (stopBtn && cancelBtn && src.indexOf(cancelBtn[0]) < src.indexOf(stopBtn[0])) {
      errors.push(`${sidebarRel}: capture cancel button must sit to the right of the stop button`);
    }
    const paintFn = src.match(/function\s+paintRecordBtn\s*\(\)\s*\{([\s\S]*?)\n\s*\}/);
    if (!paintFn) {
      errors.push(`${sidebarRel}: missing paintRecordBtn() for the capture toggle`);
    } else {
      const body = paintFn[1];
      for (const token of ['aria-pressed', "'mic'", "'pause'", "'play'", 'recording.record.startBtn', 'recording.record.pauseBtn', 'recording.record.resumeBtn']) {
        if (!body.includes(token)) errors.push(`${sidebarRel}: paintRecordBtn must wire three-state toggle token ${token}`);
      }
    }
  }
  for (const [rel, abs] of [[sidebarRel, sidebarPath], [cssRel, cssPath]]) {
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    const hex = src.match(/#[0-9a-fA-F]{3,8}\b/);
    if (hex) errors.push(`${rel}: literal color ${hex[0]} — use design tokens (--ds-* / --btn-* / rgb(var(--sapphire)))`);
    const rgba = src.match(/\brgba?\(\s*\d/);
    if (rgba) errors.push(`${rel}: literal rgb()/rgba() color ${rgba[0]} — use design tokens`);
  }
}

export function runActionPillGroupAudit(rootDir = DEFAULT_ROOT) {
  const errors = [];
  const webRoot = path.join(rootDir, 'src', 'main', 'resources', 'web');
  const specPath = path.join(rootDir, 'design-language', 'references', 'frontend', 'action-pill-group-spec.md');
  const uiKitCssPath = path.join(webRoot, 'css', 'ui-kit.css');
  const glassCssPath = path.join(webRoot, 'css', 'glass.css');
  const botModeCssPath = path.join(webRoot, 'css', 'botMode.css');
  const uiKitJsPath = path.join(webRoot, 'js', 'uiKit.js');
  const indexHtmlPath = path.join(webRoot, 'index.html');

  // 1. Spec & single-source CSS/JS contract
  if (!fs.existsSync(specPath)) {
    errors.push('Missing design-language/references/frontend/action-pill-group-spec.md');
  }
  if (!fs.existsSync(uiKitCssPath)) {
    errors.push('Missing src/main/resources/web/css/ui-kit.css');
  } else {
    const css = fs.readFileSync(uiKitCssPath, 'utf8');
    if (!/\.ui-pill-group(?:\s*,\s*\.[a-z0-9-]+)*\s*\{[\s\S]*?overflow:\s*visible\s*;/.test(css)) {
      errors.push('css/ui-kit.css: .ui-pill-group must declare overflow: visible so corner badges are not clipped');
    }
    if (!/\.ui-pill-group--compact\s*\{/.test(css)) {
      errors.push('css/ui-kit.css: missing .ui-pill-group--compact rule for dense panel/card headers');
    }
    if (!/\.ui-pill-btn[\s\S]*?border:\s*0\s*;/.test(css)) {
      errors.push('css/ui-kit.css: .ui-pill-btn must declare border: 0');
    }
    if (!/\.ui-pill-btn[\s\S]*?position:\s*relative\s*;[\s\S]*?overflow:\s*visible\s*;/.test(css)) {
      errors.push('css/ui-kit.css: .ui-pill-btn must declare position: relative and overflow: visible');
    }
  }

  if (!fs.existsSync(glassCssPath)) {
    errors.push('Missing src/main/resources/web/css/glass.css');
  } else {
    const glass = fs.readFileSync(glassCssPath, 'utf8');
    for (const cls of ['.ui-pill-group', '.action-pill-group', '.bot-topbar-pill', '.header-actions-pill', '.stand-fab-group.is-pill']) {
      if (!glass.includes(cls)) {
        errors.push(`css/glass.css: missing single-source glass registration for ${cls}`);
      }
    }
  }

  if (fs.existsSync(botModeCssPath)) {
    const botCss = fs.readFileSync(botModeCssPath, 'utf8');
    if (!/\.bot-topbar-pill\s*\{[\s\S]*?overflow:\s*visible\s*;/.test(botCss)) {
      errors.push('css/botMode.css: .bot-topbar-pill must declare overflow: visible');
    }
  }

  if (!fs.existsSync(uiKitJsPath)) {
    errors.push('Missing src/main/resources/web/js/uiKit.js');
  } else {
    const uiKitJs = fs.readFileSync(uiKitJsPath, 'utf8');
    if (!/export\s+function\s+createUiPillGroup\s*\(/.test(uiKitJs)) {
      errors.push('js/uiKit.js: missing export function createUiPillGroup');
    }
  }

  // 2. index.html enforced surfaces & generic container scan
  let checkedFiles = 0;
  if (!fs.existsSync(indexHtmlPath)) {
    errors.push('Missing src/main/resources/web/index.html');
  } else {
    checkedFiles += 1;
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    if (!/<div[^>]*id="bot-topbar-pill"[^>]*class="[^"]*\bbot-topbar-pill\b/.test(html)) {
      errors.push('index.html: #bot-topbar-pill must carry .bot-topbar-pill');
    }
    if (!/<div[^>]*id="header-actions-pill"[^>]*class="[^"]*\bheader-actions-pill\b/.test(html)) {
      errors.push('index.html: #header-actions-pill must carry .header-actions-pill');
    }
    const explorerBlock = html.match(/<div[^>]*class="([^"]*\bexplorer-actions\b[^"]*)"[^>]*>([\s\S]*?)<\/div>/);
    if (!explorerBlock) {
      errors.push('index.html: missing .explorer-actions container');
    } else {
      if (!/\bui-pill-group\b/.test(explorerBlock[1])) {
        errors.push('index.html: .explorer-actions must carry .ui-pill-group');
      }
      const btnClasses = [...explorerBlock[2].matchAll(/<button[^>]*class="([^"]*)"/g)].map((m) => m[1]);
      if (btnClasses.length < 2 || btnClasses.some((c) => !/\bui-pill-btn\b/.test(c))) {
        errors.push('index.html: all buttons inside .explorer-actions must carry .ui-pill-btn');
      }
    }

    // Generic multi-icon action container scan in index.html
    for (const m of html.matchAll(/<div[^>]*class="([^"]*\b(?:header-actions|card-actions|topbar-actions|panel-actions)\b[^"]*)"[^>]*>([\s\S]*?)<\/div>/g)) {
      const cls = m[1];
      const body = m[2];
      if (isExemptContainer(cls)) continue;
      const btnCount = (body.match(/<button\b/g) || []).length;
      if (btnCount >= 2 && !hasRegisteredPillClass(cls)) {
        errors.push(`index.html: multi-button action container "${cls}" (${btnCount} buttons) must use a registered pill-group class`);
      }
    }
    scanMarkupSource('index.html', html, errors);
  }

  // 3. JS enforced surfaces & generic container scan
  const jsFiles = walkJsFiles(path.join(webRoot, 'js'));
  for (const fullPath of jsFiles) {
    checkedFiles += 1;
    const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    const src = fs.readFileSync(fullPath, 'utf8');

    if (rel === 'src/main/resources/web/js/projectTab.js') {
      const hasContainer = /class="[^"]*\bproject-card-actions\b[^"]*\bui-pill-group\b/.test(src);
      const hasGitvizPill = /class="[^"]*\bproject-gitviz-btn\b[^"]*\bui-pill-btn\b/.test(src);
      const hasUnmountPill = /class="[^"]*\bproject-unmount-btn\b[^"]*\bui-pill-btn\b/.test(src);
      if (!hasContainer || !hasGitvizPill || !hasUnmountPill) {
        errors.push(`${rel}: project card header buttons (.project-gitviz-btn + .project-unmount-btn) must be wrapped in .project-card-actions.ui-pill-group with .ui-pill-btn`);
      }
    }

    if (rel === 'src/main/resources/web/js/canvas.js') {
      const hasContainer = /class="[^"]*\bdeck-card-actions\b[^"]*\bui-pill-group\b/.test(src);
      const hasXPill = /class="[^"]*\bdeck-card-x\b[^"]*\bui-pill-btn\b/.test(src);
      const hasPopPill = /className\s*=\s*['"][^'"]*\bdeck-card-pop\b[^'"]*\bui-pill-btn\b/.test(src);
      if (!hasContainer || !hasXPill || !hasPopPill) {
        errors.push(`${rel}: deck card corner buttons (.deck-card-pop + .deck-card-x) must be wrapped in .deck-card-actions.ui-pill-group with .ui-pill-btn`);
      }
    }

    if (rel === 'src/main/resources/web/js/todoTilesPanel.js') {
      const actionBlocks = [...src.matchAll(/<div[^>]*class="([^"]*\btd-header-actions\b[^"]*)"[^>]*>([\s\S]*?)<\/div>/g)];
      const badBlock = actionBlocks.some((m) => !/\bui-pill-group\b/.test(m[1]) || [...m[2].matchAll(/<button[^>]*class="([^"]*)"/g)].some((b) => !/\bui-pill-btn\b/.test(b[1])));
      if (!actionBlocks.length || badBlock) {
        errors.push(`${rel}: .td-header-actions must carry .ui-pill-group and all buttons inside must carry .ui-pill-btn`);
      }
    }

    if (rel === 'src/main/resources/web/js/mobile/chatChrome.js') {
      if (!/bot-topbar-pill/.test(src)) {
        errors.push(`${rel}: mobile topbar pill must use .bot-topbar-pill`);
      }
    }

    if (rel === 'src/main/resources/web/js/bgAgentPopup.js') {
      const hasHeaderPill = /className\s*:\s*['"][^'"]*\bbgagent-header-actions\b[^'"]*\b(?:ui-pill-group|action-pill-group)\b/.test(src);
      if (!hasHeaderPill) {
        errors.push(`${rel}: .bgagent-header-actions must use .ui-pill-group / .action-pill-group`);
      }
    }

    // Generic template scan for multi-button header/panel/card action containers
    for (const m of src.matchAll(/<div[^>]*class="([^"]*\b(?:header-actions|card-actions|topbar-actions|panel-actions)\b[^"]*)"[^>]*>([\s\S]*?)<\/div>/g)) {
      const cls = m[1];
      const body = m[2];
      if (isExemptContainer(cls)) continue;
      const btnCount = (body.match(/<button\b/g) || []).length;
      if (btnCount >= 2 && !hasRegisteredPillClass(cls)) {
        errors.push(`${rel}: multi-button action container "${cls}" (${btnCount} buttons) must use a registered pill-group class`);
      }
    }
    scanMarkupSource(rel, src, errors);
  }

  scanCaptureTransport(rootDir, errors);

  return { ok: errors.length === 0, errors, checkedFiles };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const rootArg = process.argv.find((a) => a.startsWith('--root='));
  const rootDir = rootArg ? path.resolve(rootArg.slice('--root='.length)) : DEFAULT_ROOT;
  const res = runActionPillGroupAudit(rootDir);
  if (!res.ok) {
    console.error(`[check-action-pill-group] FAIL (${res.errors.length} issue(s)):`);
    for (const err of res.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`[check-action-pill-group] OK (${res.checkedFiles} files checked, 0 violations)`);
}
