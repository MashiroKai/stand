#!/usr/bin/env node
// 标准：侧栏面板顶部标准__20261125_191104.md。严格范围：消息和收藏；其他面板待统一。
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root = process.env.SIDEBAR_TOP_ROOT || fileURLToPath(new URL('..', import.meta.url));
const web = join(root, 'src/main/resources/web');
const read = p => readFileSync(join(web, p), 'utf8');
const errors = [];
for (const [file, patterns] of [
  ['index.html', [/id="panel-messages"/, /class="panel-header"/, /class="panel-title"/]],
  ['js/panelSearch.js', [/fm-msg-search panel-top-search/, /buildFieldShell\(input/]],
  // 手机面板顶栏单源批（2026-11-30）：侧栏实例整头替换为 panel-header/panel-title
  // 共享族（不再 cfp-title 复用改造）。
  ['js/canvasFavoritesPage.js', [/className = 'panel-header'/, /className = 'panel-title'/, /classList\.add\('panel-top-search'\)/, /buildFieldShell\(input/]],
]) for (const pattern of patterns) if (!pattern.test(read(file))) errors.push(`${file}: 缺少 ${pattern}`);
// 旧文件树标题只允许逐条原样存在；基线随位置、值变化立即报红，不自动更新。
// 行号重钉（2026-12-01，mobile-no-truncate 批）：browser-takeover 批在 split.css
// 头部前置 .takeover-* 块（base 497c51e56 已含），.explorer-header 10 → 40 行；
// 声明值逐字未变（padding 同值），按闸纪律人工核值后重钉行号。
// 重钉（2026-12-17，任务 #4980 清基线红）：48d0689ac「prevent explorer header title
// truncation at 208px sidebar width」把 .explorer-header 水平内距 14→10px 并新增
// .explorer-actions 紧凑胶囊与 .dev-chip 紧凑内距（同批 picker-device-switch 头部
// 设备 chip 常驻导致侧栏变窄）；同时文件头前置块使 .explorer-header 行号 133 → 424。
// 声明值逐字核对后登记，基线仍只许减不许升。
// 行号重钉（2026-12-17，任务 #4980 第13波 round-corners 收口）：在 split.css 前述
// 位置插入 border-radius 声明（值未变），三处基线分别 +6/+6/+8 行，人工核值后重钉。
// 行号重钉（2026-12-19，clamp-rollback-20261219，作者裁定回滚 12-17 第 15 波删掉的钳制）：
// 前序恢复声明使 split.css 行数增加，四处基线分别 389→395、432→438（两条）、933→943 行；
// 声明选择器/属性/值逐字核对未变，按闸纪律人工核值后重钉行号（未新增/放宽任何基线条目）。
// 行号重钉（2026-12-20，train2-fix-visual：列车 2 整合 r1 门红修正）：.explorer-header
// .dev-chip 规则声明值逐字未变（gap: 3px 自 48d0689ac 起未动，git log -S 'gap: 3px' 在
// 143592512..3c88d9212 为空），仅行号位移——范围基（landing-1 合入点）上已在 982（943 的
// 钉死先于该位移，属主线侧无意漂移），列车成员 f0a9a0b0d（desktop-mobile stage1）又上移
// 6 行至 988（门禁去注释后实测 950）。按闸纪律人工核值后重钉 943→950，未新增/放宽条目。
const baseline = [
  { file: 'split.css', line: 385, selector: '.explorer-header', prop: 'padding', value: 'var(--ds-space-block-y) 10px var(--ds-space-1)', reason: '48d0689ac 侧栏头部窄宽防截断，旧水平间距 14→10px（2026-12-20 reland 合并随 split.css 截断删除重钉行号）' },
  { file: 'split.css', line: 428, selector: '.explorer-header .explorer-actions.ui-pill-group--compact', prop: 'padding', value: '2px', reason: '48d0689ac 头部动作紧凑胶囊（26px 高）（2026-12-20 reland 重钉）' },
  { file: 'split.css', line: 428, selector: '.explorer-header .explorer-actions.ui-pill-group--compact', prop: 'gap', value: '1px', reason: '48d0689ac 头部动作紧凑胶囊（26px 高）（2026-12-20 reland 重钉）' },
  { file: 'split.css', line: 951, selector: '.explorer-header .dev-chip', prop: 'gap', value: '3px', reason: '48d0689ac 头部常驻设备 chip 紧凑内距（2026-12-20 reland 重钉；20261220c 列车重钉 939→951（闸行号按去注释文本计），#5454/#5505 上方增删行使之下移，值未动）' },
];
const seen = new Set();
const dir = join(web, 'css');
for (const file of readdirSync(dir).filter(x => x.endsWith('.css'))) {
  const text = read(`css/${file}`).replace(/\/\*[\s\S]*?\*\//g, '');
  // 匹配受控面板的专有选择器，禁止硬编码几何；共享类由下方精确契约限制。
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim(), body = m[2];
    // 受控面板下的通配和属性选择器可能绕开类名检查：明确禁止为其另写顶部造型。
    if (/#panel-(?:favorites|messages|contacts|sessions)\b[^,{]*(?:\*|\[)/.test(selector) && /(?:border(?:-[\w-]+)?-radius|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|(?:row-|column-)?gap|font-size|color|background(?:-color)?)\s*:/i.test(body)) errors.push(`泛型侧栏选择器不可另画顶部样式 css/${file}: ${selector}`);
    const legacy = /(?:\.explorer-(?:header|title|search-row|search-input)|#explorer-search(?:-row)?|#fm-contacts-body\s+\.fm-search(?:-block)?)(?![\w-])/.test(selector);
    if (legacy) for (const declaration of body.split(';')) {
      const d = /^\s*(border(?:-[\w-]+)?-radius|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|(?:row-|column-)?gap|font-size|color|background(?:-color)?)\s*:\s*(.+?)\s*$/i.exec(declaration);
      if (!d || !/(?:\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%)|#[\da-f]{3,8}\b|\brgba?\(|\bhsla?\()/i.test(d[2])) continue;
      const line = text.slice(0, m.index + m[1].indexOf(selector)).split('\n').length;
      const index = baseline.findIndex(b => b.file === file && b.line === line && b.selector === selector && b.prop === d[1] && b.value === d[2]);
      if (index < 0) errors.push(`未登记的侧栏顶部样式 css/${file}: ${selector} ${d[1]}: ${d[2]}`);
      else seen.add(index);
    }
    if (!/(?:#panel-(?:favorites|messages).*?(?:cfp-bar|cfp-title|cfp-search|fm-msg-search|panel-header|panel-title|sf-field)|\.cfp-(?:bar|title|search)(?:\s|\{|,|$))/s.test(selector)) continue;
    if (file === 'canvasFavorites.css' && !/#panel-favorites/.test(selector)) continue; // 手机页面另行管理
    for (const declaration of body.split(';')) {
      const geometry = /^\s*(?:border(?:-[\w-]+)?-radius|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|(?:row-|column-)?gap|font-size)\s*:\s*(.+)$/i.exec(declaration);
      if (geometry && /\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%)/i.test(geometry[1])) errors.push(`css/${file}: ${selector.trim()} ${declaration.trim()}`);
      if (/^\s*(?:color|background(?:-color)?|border(?:-\w+)?-color)\s*:\s*[^;]*(?:#[\da-f]{3,8}\b|rgba?\(|hsla?\()/i.test(declaration)) errors.push(`css/${file}: ${selector} ${declaration.trim()}`);
    }
  }
}
for (const [index, b] of baseline.entries()) if (!seen.has(index)) errors.push(`基线缺失或位置改变: css/${b.file} ${b.selector} ${b.prop}: ${b.value}`);
// 文件树搜索内联造型为已知旧账：逐行精确定位，改变或移动都需要重新裁定。
const explorerLines = read('js/explorer.js').split('\n');
for (const [line, value] of [
  [1131, "  input.setAttribute('style', 'flex:1 1 auto;min-width:0;padding:var(--ds-space-1) var(--ds-space-2);border-radius:var(--ds-radius-input);'"],
  [1132, "    + 'border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);'"],
  [1133, "    + 'color:inherit;font:var(--ds-fs-hint)/1.4 inherit;');"],
]) if (explorerLines[line - 1] !== value) errors.push(`js/explorer.js:${line}: 文件树搜索旧账发生改动或移动`);
// 已知装配点不得注入顶部内联造型；不声称可静态证明任意跨模块 DOM 写入。
for (const [file, start, end] of [
  ['js/panelSearch.js', 'function buildMsgSearch()', 'const status ='],
  ['js/canvasFavoritesPage.js', 'function buildPage(', '// 分类 tab'],
  ['js/canvasFavoritesPage.js', 'export function mountFavoritesSidebar()', 'void syncFavoritesFromEngine()'],
]) {
  const source = read(file), begin = source.indexOf(start), finish = source.indexOf(end, begin);
  if (begin < 0 || finish < 0) { errors.push(`${file}: 顶部注入点定位失败`); continue; }
  const section = source.slice(begin, finish);
  if (/\.style\s*(?:\.|\[|=)|\.setAttribute\s*\(\s*['"]style['"]|\.style\.setProperty\s*\(/.test(section)) errors.push(`${file}: 已知顶部装配点禁止内联样式注入`);
}
const shared = read('css/searchField.css');
if (!/\.panel-top-search\s*\{[^}]*padding:\s*var\(--ds-space-2\) var\(--ds-space-2\) 0\s*;/s.test(shared)) errors.push('css/searchField.css: 共享搜索区契约变更');
if (errors.length) { console.error(`sidebar-top: RED\n${errors.join('\n')}`); process.exit(1); }
console.log('sidebar-top: OK；待统一清单：联系人、待办、文件树等其他面板');
