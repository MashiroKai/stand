#!/usr/bin/env node
// gen-root-whitelist.mjs — 根目录白名单生成/校验器（CONVENTIONS §6.2(a)，机械生成、禁手工增补）
//
// 契约出处：
//   - <dataRoot>/docs/CONVENTIONS.md §6.2(a)：名单由代码机械生成（路径模式 ∪ 引用字面量追溯），
//     落盘带生成命令与名单 sha256；ws 层 = <ws>/.nebflow/tools/root-whitelist.json，
//     home 层 = <homeRoot>/tools/root-whitelist-home.json。
//   - <dataRoot>/docs/CONVENTIONS.md §6.5 / 设计卡 20260910_nebflow-root-governance-design-v2.md §2/§6：
//     判据分层 C-1 —— --check 权威判据 = allowSetSha256 + whitelist 声明 + 逐名 class；
//     entrySetSha256 仅为信息字段；非允许类漂移只出 [hint] 条目集漂移，不判名单过期。
//   - 允许类集合（五类，ALLOWED）= ENGINE / CONTRACT / PROCESS-DEST / RESERVED / IGNORE。
//   - R4 作者裁定留存面（AUTHOR_KEEP_HOME，仅 home scope）：显式登记「有意留存 + 逐条理由在案」，
//     class=RESERVED，source=author-ruling:<日期>#<项号> <理由>；节点/分发器不得自增（越权）。
//
// 白名单规则（rules[] 字段与判定顺序一致）：
//   R1c dataRoot / "X"（含 NebflowHome / PathUtil.dataRoot 接收者）
//   R1d Paths.get(dataRoot, "X")
//   R2  trace:path-position-literal in src/main/scala + scripts（N-7 写入者追溯；判据=路径位）：
//       R2j `/` 连接链 / R2p 路径 API 实参（Paths.get/resolve）/ R2s File.separator 链 /
//       R2d 路径元素名 val 声明 / R2e 路径位 Seq/List 枚举。
//       实现口径（本实现声明的确定性近似）：仅当源码行内出现根接收者
//       （dataRoot | NebflowHome | PathUtil.dataRoot | workspace | .nebflow | Paths.get | resolve）
//       时，该行字符串字面量的「根后首段」才计锚；注释文本与数据键位不算锚（匹配前剥离
//       /* */ 块注释与行注释）。R2 只产锚与候选，class 仍走 R3/R4/P3/P4。
//   R3  design-specified classes：ws 的 Spec=CONTRACT；ws 的 docs/reports/evidence/tools/test/
//       incoming=PROCESS-DEST（CONVENTIONS §6.3 落位目录 + incoming 显式声明面）；
//       表 A-1 预留名 skills/commands/Agent.md=RESERVED；忽略表 .DS_Store/INDEX.md/README.md/.git=IGNORE。
//   R4  AUTHOR_KEEP_HOME（仅 home；声明体 AUTHOR_KEEP_HOME 常量，硬编码、不经运行时输入）。
//   P3  残留正则=JUNK（判形态 ≠ 可删，N-3）：^probe-write$ | \.bak$ | \.bak-.*$ |
//       \.split-bak(\.\d+)?$ | \.orig$ | \.rej$ | ~$ | \.tmp$ | \.swp$ | ^\.DS_Store$
//   P4  兜底=PROCESS（N-4：歧义一律 PROCESS，绝不当垃圾）。
//
// sha256 规范形（本实现定义；无遗留实现可继承，见报告规格缺口 #1）：
//   entrySetSha256 = sha256(全部条目名按码点排序，以 "\n" 连接，无尾换行)
//   allowSetSha256 = sha256(允许类条目名按码点排序，以 "\n" 连接，无尾换行)
//
// 用法：
//   node .nebflow/tools/gen-root-whitelist.mjs --scope ws --write   # 从 ws 根重生成名单
//   node .nebflow/tools/gen-root-whitelist.mjs --check              # 权威校验（缺省 scope=ws）
//   node .nebflow/tools/gen-root-whitelist.mjs --scope home --root <homeRoot> --write
// 退出码：0 = 一致；1 = 名单过期（--check）；2 = 契约/环境错误（缺文件、缺 --root 等）。
// 禁手工编辑名单件；名单过期 ⇒ --write 重生成 + 更新 sha（N-6）。

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, join, dirname } from 'node:path';

const ALLOWED = new Set(['ENGINE', 'CONTRACT', 'PROCESS-DEST', 'RESERVED', 'IGNORE']);
const RESIDUE = [
  /^probe-write$/, /\.bak$/, /\.bak-.*$/, /\.split-bak(\.\d+)?$/,
  /\.orig$/, /\.rej$/, /~$/, /\.tmp$/, /\.swp$/, /^\.DS_Store$/,
];
const CONTRACT_DECL = { ws: ['Spec'], home: [] };
const PROCESS_DEST_DECL = { ws: ['docs', 'reports', 'evidence', 'tools', 'test', 'incoming'], home: [] };
const RESERVED_DECL = ['skills', 'commands', 'Agent.md'];
const IGNORE_DECL = ['.DS_Store', 'INDEX.md', 'README.md', '.git'];
// R4 声明体：{条目名: 'author-ruling:<YYYY-MM-DD>#<项号> <逐条理由>'}。仅 home scope 生效。
// 本机（DESKTOP-SPE3UDA）现无在案作者裁定条目 ⇒ 空声明体；登记须随作者裁定逐条补入，节点禁自增。
const AUTHOR_KEEP_HOME = {};

const RULES = [
  'R1c dataRoot / "X"',
  'R1d Paths.get(dataRoot, "X")',
  'R2 trace:path-position-literal in src/main/scala + scripts（N-7 写入者追溯；判据=路径位：R2j `/` 连接 / R2p 路径 API 实参 / R2s File.separator 链 / R2d 路径元素名声明 / R2e 名称枚举；注释文本与数据键位不算锚，见头注释「R2 判据」节）',
  'R3 design-specified classes（Spec=CONTRACT；ws 的 evidence/reports/tools=PROCESS-DEST；表 A-1 预留名=RESERVED；§6.4-3 忽略表=IGNORE）',
  'R4 作者裁定留存面（AUTHOR_KEEP_HOME，仅 home scope）：显式登记「有意留存 + 逐条理由在案」的根层条目入白名单，class 沿用既有 RESERVED（零新增类），source=`author-ruling:<日期>#<项号> <逐条理由>`；显式声明优先于形态类（JUNK/PROCESS），条目离根即同步撤名',
  'P3 残留正则=JUNK（判形态 ≠ 可删）；P4 兜底=PROCESS（N-4）',
  'C-1 判据分层（2026-09-13）：`--check` 权威判据 = allowSetSha256 + whitelist 声明 + 逐名 class；entrySetSha256=信息字段；非允许类漂移交巡检 I-1/基线（Q1 裁定：阶段文档不入名单）',
];

// ---------- args ----------
const argv = process.argv.slice(2);
const getArg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
};
const hasFlag = (name) => argv.includes(name);
const scope = getArg('--scope') ?? 'ws';
if (!['ws', 'home'].includes(scope)) fail(2, `未知 --scope '${scope}'（仅 ws|home）`);
if (!hasFlag('--write') && !hasFlag('--check')) fail(2, '缺动作：需 --write 或 --check（用法见头注释）');

const wsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rootArg = getArg('--root');
let root;
if (rootArg) root = resolve(rootArg);
else if (scope === 'ws') root = join(wsRoot, '.nebflow');
else fail(2, 'home scope 需显式 --root <homeRoot>（如 --root ~/.nebflow）');
if (!existsSync(root)) fail(2, `根目录不存在：${root}`);
// trace 源根：缺省 = 工作区根（引擎仓 checkout）；测试/合成工作区用 --source <dir> 指向
// 微型样本仓，或 --source none 跳过源码扫描（非引擎工作区合法形态：白名单仅 R3/P 类）。
const sourceArg = getArg('--source');
const sourceRoot = sourceArg ? (sourceArg === 'none' ? null : resolve(sourceArg)) : wsRoot;

const whitelistName = scope === 'ws' ? 'root-whitelist.json' : 'root-whitelist-home.json';
const whitelistPath = join(root, 'tools', whitelistName);

function fail(code, msg) {
  console.error(`[gen-root-whitelist] ${msg}`);
  process.exit(code);
}
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const namesSha = (names) => sha256([...names].sort().join('\n'));

// ---------- source trace（R1/R2）----------
const HOME_RECEIVER = /dataRoot|NebflowHome|PathUtil\.dataRoot/;
const WS_RECEIVER = /workspace|\.nebflow|Paths\.get|resolve/;
const HOME_PATTERNS = [
  { re: /(?:dataRoot|NebflowHome|PathUtil\.dataRoot)\s*\/\s*"([^"]+)"/g },
  { re: /Paths\.get\(\s*dataRoot\s*,\s*"([^"]+)"\s*\)/g },
];
const WS_PATTERNS = [
  { re: /\.nebflow"\s*\/\s*"([^"]+)"/g },
  { re: /Paths\.get\(\s*[^,()]*workspace[^,()]*,(?:\s*"[^"]*"\s*,)*\s*"([^"]+)"\s*\)/g },
];
// R2 近似：根接收者行内的字符串字面量候选（过滤空白/过长/明显非路径元素）。
const STRING_LIT = /"([^"\\\s]{1,64})"/g;
const TRACE_TAG = 'trace:path-position-literal (N-7)';
const PATTERN_TAG = 'pattern:R1c+R1d';

function stripComments(text, ext) {
  // 剥离 /* */ 块注释；行注释仅剥 `//`（.py/.sh 用 #）。字符串内 // 的误剥由
  // 「行须命中根接收者才算候选」兜住；本函数只为降低注释噪声，不做完整词法。
  let out = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (ext === '.py' || ext === '.sh') out = out.replace(/(^|[^"\\])#[^\n]*/g, '$1');
  else out = out.replace(/(^|[^:"\\])\/\/[^\n]*/g, '$1');
  return out;
}

function traceSource() {
  // name -> { patternAnchors:Set, traceAnchors:Set }
  const hits = new Map();
  const add = (name, anchor, kind) => {
    if (!hits.has(name)) hits.set(name, { patternAnchors: new Set(), traceAnchors: new Set() });
    hits.get(name)[kind].add(anchor);
  };
  if (!sourceRoot) return hits;
  const receiver = scope === 'home' ? HOME_RECEIVER : WS_RECEIVER;
  const pats = scope === 'home' ? HOME_PATTERNS : WS_PATTERNS;
  const scanRoots = ['src/main/scala', 'scripts'].map((p) => join(sourceRoot, p));
  const files = [];
  const walk = (dir, depth) => {
    if (depth > 6 || !existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (['target', 'node_modules', '.git', '__pycache__'].includes(e.name)) continue;
        walk(p, depth + 1);
      } else if (/\.(scala|java|mjs|cjs|py|sh)$/.test(e.name)) files.push(p);
    }
  };
  for (const r of scanRoots) walk(r, 0);

  for (const file of files) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const clean = stripComments(text, file.slice(file.lastIndexOf('.')));
    const rel = file.slice(sourceRoot.length + 1).replaceAll('\\', '/');
    clean.split('\n').forEach((line, i) => {
      if (!receiver.test(line)) return;
      const anchor = `${rel}:${i + 1}`;
      for (const { re } of pats) {
        for (const m of line.matchAll(re)) add(m[1], anchor, 'patternAnchors');
      }
      for (const m of line.matchAll(STRING_LIT)) add(m[1], anchor, 'traceAnchors');
    });
  }
  return hits;
}

// ---------- disk entries ----------
function listRoot() {
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.name !== '.' && e.name !== '..')
    .map((e) => ({ name: e.name, kind: e.isDirectory() ? 'dir' : e.isSymbolicLink() ? 'link' : 'file' }));
}

function classify(name, traced) {
  if (IGNORE_DECL.includes(name)) return { class: 'IGNORE', source: 'R3 忽略表（§6.4-3）', anchors: [] };
  if (traced) {
    const anchors = [...traced.patternAnchors, ...traced.traceAnchors].sort();
    const source = traced.patternAnchors.size ? PATTERN_TAG : TRACE_TAG;
    return { class: 'ENGINE', source, anchors };
  }
  if ((CONTRACT_DECL[scope] ?? []).includes(name)) return { class: 'CONTRACT', source: 'R3 设计指定（表 A-1/§6.2）', anchors: [] };
  if ((PROCESS_DEST_DECL[scope] ?? []).includes(name)) return { class: 'PROCESS-DEST', source: 'R3 落位声明面（§6.3/PROCESS_DEST）', anchors: [] };
  if (RESERVED_DECL.includes(name)) return { class: 'RESERVED', source: 'R3 表 A-1 预留名', anchors: [] };
  if (scope === 'home' && AUTHOR_KEEP_HOME[name]) return { class: 'RESERVED', source: AUTHOR_KEEP_HOME[name], anchors: [] };
  if (RESIDUE.some((re) => re.test(name))) return { class: 'JUNK', source: 'P3 残留形态（判形态 ≠ 可删，N-3）', anchors: [] };
  return { class: 'PROCESS', source: 'P4 兜底（N-4：歧义一律 PROCESS，绝不当垃圾）', anchors: [] };
}

function buildModel() {
  const traced = traceSource();
  const entries = {};
  for (const { name } of listRoot()) {
    entries[name] = classify(name, traced.get(name));
  }
  const allNames = Object.keys(entries);
  const allowNames = allNames.filter((n) => ALLOWED.has(entries[n].class));
  return {
    entries, allNames: allNames.sort(), allowNames: allowNames.sort(),
    nonAllowNames: allNames.filter((n) => !ALLOWED.has(entries[n].class)).sort(),
  };
}

// ---------- main ----------
// 名单件自落于 <root>/tools/ ⇒ 先建目录再建模，模型与落盘后世界一致（tools/ 以
// PROCESS-DEST 声明面入名单，避免自指造成的「名单永远过期」）。
if (hasFlag('--write')) mkdirSync(join(root, 'tools'), { recursive: true });
const model = buildModel();

if (hasFlag('--write')) {
  const genCommand = `node gen-root-whitelist.mjs --scope ${scope}${rootArg ? ` --root ${rootArg.replaceAll('\\', '/')}` : ''} --write`;
  const doc = {
    schema: 'root-whitelist/1',
    scope,
    root: root.replaceAll('\\', '/'),
    ws: wsRoot.replaceAll('\\', '/'),
    generatedAt: new Date().toISOString(),
    generatedBy: 'node .nebflow/tools/gen-root-whitelist.mjs',
    genCommand,
    rules: RULES,
    entryCount: model.allNames.length,
    whitelistCount: model.allowNames.length,
    entrySetSha256: namesSha(model.allNames),
    allowSetSha256: namesSha(model.allowNames),
    whitelist: model.allowNames,
    processEntries: model.nonAllowNames,
    entries: Object.fromEntries(model.allNames.map((n) => [n, {
      class: model.entries[n].class, source: model.entries[n].source, anchors: model.entries[n].anchors,
    }])),
  };
  writeFileSync(whitelistPath, JSON.stringify(doc, null, 2) + '\n');
  console.log(`[gen-root-whitelist] --write 完成：${whitelistPath}`);
  console.log(`  entries=${doc.entryCount} whitelist=${doc.whitelistCount}`);
  console.log(`  entrySetSha256=${doc.entrySetSha256}`);
  console.log(`  allowSetSha256=${doc.allowSetSha256}`);
  console.log(`  genCommand: ${genCommand}`);
  process.exit(0);
}

// --check（C-1 权威判据）
if (!existsSync(whitelistPath)) fail(2, `名单件缺失（契约错误，缺文件不静默）：${whitelistPath} —— 先 --write 生成`);
let file;
try { file = JSON.parse(readFileSync(whitelistPath, 'utf8')); }
catch (e) { fail(2, `名单件不可解析：${whitelistPath} —— ${e.message}`); }

const problems = [];
const hints = [];
if (file.schema !== 'root-whitelist/1') problems.push(`schema 漂移: ${file.schema}`);
if (file.scope !== scope) problems.push(`scope 漂移: file=${file.scope} check=${scope}`);
const fileAllow = [...(file.whitelist ?? [])].sort();
if (fileAllow.join('\n') !== model.allowNames.join('\n')) {
  const miss = model.allowNames.filter((n) => !fileAllow.includes(n));
  const extra = fileAllow.filter((n) => !model.allowNames.includes(n));
  if (miss.length) problems.push(`missing: ${miss.join(', ')}`);
  if (extra.length) problems.push(`extra: ${extra.join(', ')}`);
}
for (const [name, meta] of Object.entries(file.entries ?? {})) {
  if (!ALLOWED.has(meta.class) && model.entries[name]) continue; // 非允许类漂移不入权威判据
  const now = model.entries[name];
  if (now && now.class !== meta.class) problems.push(`class-drift: ${name} file=${meta.class} now=${now.class}`);
}
const fileAllowSha = file.allowSetSha256;
if (fileAllowSha && fileAllowSha !== namesSha(model.allowNames)) {
  problems.push(`allowSetSha256 不一致: file=${fileAllowSha} now=${namesSha(model.allowNames)}`);
}
if ((file.entryCount ?? -1) !== model.allNames.length || (file.whitelistCount ?? -1) !== model.allowNames.length) {
  hints.push(`条目集漂移: entryCount file=${file.entryCount} now=${model.allNames.length}`);
}
const fileNonAllow = [...(file.processEntries ?? [])].sort();
const driftAdd = model.nonAllowNames.filter((n) => !fileNonAllow.includes(n));
const driftDel = fileNonAllow.filter((n) => !model.nonAllowNames.includes(n));
for (const n of driftAdd) hints.push(`条目集漂移: 新增非允许类 ${n}`);
for (const n of driftDel) hints.push(`条目集漂移: 移除非允许类 ${n}`);

for (const h of hints) console.log(`[hint] ${h}`);
if (problems.length) {
  console.error('[gen-root-whitelist] --check 红灯：名单与代码/根不一致 ⇒ 重生成 + 更新 sha（N-6）');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`[gen-root-whitelist] --check 绿：whitelist=${model.allowNames.length} entries=${model.allNames.length}`);
process.exit(0);
