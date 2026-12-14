#!/usr/bin/env node
// check-root-hygiene.mjs — 根目录只读巡检（CONVENTIONS §6.5；设计卡 v2 §6.2/§6.4）
//
// 契约出处：
//   - <dataRoot>/docs/CONVENTIONS.md §6.5：退出码 0 = 无新增越界；1 = 有。判据 = 根目录条目
//     − 白名单 − 索引件，且只对巡检基线之后新增的条目告警（存量不报，否则天天红 = 噪声）。
//   - 误报抑制（§6.5）：24h 宽限（--no-grace 关闭）/ 白名单 sha 校验 / 忽略表 /
//     worktree symlink 例外 / 巡检产物落 tmp/ 不计入统计。
//   - 巡检产物：<root>/tmp/root-hygiene.json（引擎 tmp 域；只读巡检脚本按自身设计写其产物
//     JSON 不受「agent 禁写 tmp/」限制，CONVENTIONS §6.3 附注）。
//   - .nebflow/ 被 repo .gitignore 整体忽略、home 根不在 repo ⇒ 接不了 CI；脚本巡检是
//     唯一可执行形态（§6.5 技术限制）。
//
// 巡检项与阈值（I-1…I-7；级别：告警/提示/红）：
//   I-1 根级非白名单条目（ws）    判据 = 根条目 − 白名单 − {INDEX.md, README.md}；只报基线后新增  阈值 ≥1        级别=告警(红)
//   I-2 同上（home）              同 I-1，根 = <homeRoot>                                          阈值 ≥1        级别=告警(红)
//   I-3 .bak 家族数量             根级 *.bak* 形态计数                                              ws >3 home >2  级别=提示
//   I-4 长期未变过程件            非白名单且 mtime > 30 天                                          ≥1             级别=提示（归档候选）
//   I-5 体量异常目录              根级非白名单目录 > 50 MB                                          ≥1             级别=提示
//   I-6 索引悬空链接              INDEX.md 内 ](x.md) 链接 exists 断言                              任一 false     级别=红
//   I-7 .DS_Store                 根级存在                                                          ≥1             级别=提示
// 退出码：0 = 无新增越界（提示不红）；1 = 有告警/红（I-1/I-2 新增、I-6 悬空）；
//         2 = 契约/环境错误（名单件缺失等 —— 缺文件不静默，显式 blocker）。
// 基线机制（设计卡 §6.2）：首次运行只写基线（<root>/tmp/root-hygiene.json，{asOf, entries}），
//   不告警；此后每次运行只对「基线中不存在的新名字」判 I-1/I-2。基线只在显式 --baseline 时重写。
// 用法：
//   node .nebflow/tools/check-root-hygiene.mjs                     # ws scope 巡检
//   node .nebflow/tools/check-root-hygiene.mjs --no-grace          # 关闭 24h 宽限
//   node .nebflow/tools/check-root-hygiene.mjs --baseline          # 重写基线快照（存量转基准）
//   node .nebflow/tools/check-root-hygiene.mjs --scope home --root <homeRoot>

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, statSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, join, dirname } from 'node:path';

const INDEX_FILES = new Set(['INDEX.md', 'README.md']);
const IGNORE = new Set(['.DS_Store', 'INDEX.md', 'README.md', '.git']);
const GRACE_MS = 24 * 60 * 60 * 1000;
const I4_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const I5_DIR_BYTES = 50 * 1024 * 1024;
const BAK_RE = /\.bak($|\.|-)|\.split-bak/;

const argv = process.argv.slice(2);
const getArg = (n) => { const i = argv.indexOf(n); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined; };
const hasFlag = (n) => argv.includes(n);

function fail(code, msg) {
  console.error(`[check-root-hygiene] ${msg}`);
  process.exit(code);
}

const scope = getArg('--scope') ?? 'ws';
if (!['ws', 'home'].includes(scope)) fail(2, `未知 --scope '${scope}'（仅 ws|home）`);
const wsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rootArg = getArg('--root');
let root;
if (rootArg) root = resolve(rootArg);
else if (scope === 'ws') root = join(wsRoot, '.nebflow');
else fail(2, 'home scope 需显式 --root <homeRoot>');
if (!existsSync(root)) fail(2, `根目录不存在：${root}`);

const whitelistName = scope === 'ws' ? 'root-whitelist.json' : 'root-whitelist-home.json';
const whitelistPath = join(root, 'tools', whitelistName);
if (!existsSync(whitelistPath)) {
  fail(2, `名单件缺失（显式 blocker，不静默跳过契约）：${whitelistPath} —— ` +
    `先运行 node .nebflow/tools/gen-root-whitelist.mjs --scope ${scope}${scope === 'home' ? ' --root <homeRoot>' : ''} --write`);
}
let wl;
try { wl = JSON.parse(readFileSync(whitelistPath, 'utf8')); }
catch (e) { fail(2, `名单件不可解析：${whitelistPath} —— ${e.message}`); }
const allow = new Set(wl.whitelist ?? []);

const baselinePath = join(root, 'tmp', 'root-hygiene.json');
const now = Date.now();
// 巡检产物自落于 <root>/tmp/ ⇒ 先建目录再列根（tmp/ 以引擎件身份进基线，
// 避免第二次运行把自己的产物目录当「新增越界」，CONVENTIONS §6.5 误报抑制 #5）。
mkdirSync(join(root, 'tmp'), { recursive: true });

// ---------- gather ----------
const listing = readdirSync(root, { withFileTypes: true })
  .filter((e) => e.name !== '.' && e.name !== '..')
  .map((e) => {
    const p = join(root, e.name);
    let mtime = 0, size = 0, isDir = e.isDirectory();
    try {
      const st = lstatSync(p);
      mtime = st.mtimeMs;
      if (st.isDirectory()) isDir = true;
      else size = st.size;
    } catch { /* 读取失败的条目仍参与名单比对 */ }
    return { name: e.name, kind: isDir ? 'dir' : e.isSymbolicLink() ? 'link' : 'file', path: p, mtime, size };
  });

function dirSize(dir, depth = 0) {
  if (depth > 4) return 0;
  let total = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) total += dirSize(p, depth + 1);
      else { try { total += statSync(p).size; } catch { /* skip */ } }
    }
  } catch { /* skip */ }
  return total;
}

function isWorktreeSymlink(entry) {
  if (entry.kind !== 'link') return false;
  const target = join(root, 'worktrees', entry.name);
  return existsSync(target);
}

// ---------- baseline ----------
let baseline = null;
if (existsSync(baselinePath)) {
  try { baseline = JSON.parse(readFileSync(baselinePath, 'utf8')); } catch { baseline = null; }
}
if (hasFlag('--baseline') || !baseline) {
  const entries = Object.fromEntries(listing.map((e) => [e.name, e.mtime]));
  mkdirSync(join(root, 'tmp'), { recursive: true });
  writeFileSync(baselinePath, JSON.stringify({
    asOf: new Date().toISOString(), scope, root: root.replaceAll('\\', '/'), entries,
  }, null, 2) + '\n');
  if (!hasFlag('--baseline')) {
    console.log(`[check-root-hygiene] 首次运行：基线已写入 ${baselinePath}（${listing.length} 条目；存量不报，之后只抓新增）`);
  } else {
    console.log(`[check-root-hygiene] --baseline：基线已重写 ${baselinePath}（${listing.length} 条目）`);
  }
  process.exit(0);
}

const baselineEntries = baseline.entries ?? {};
const violations = [];
const hints = [];
let graceSuppressed = 0;

for (const e of listing) {
  const { name } = e;
  if (allow.has(name) || IGNORE.has(name)) continue;
  if (INDEX_FILES.has(name)) continue;
  if (isWorktreeSymlink(e)) continue;
  const isNew = !(name in baselineEntries);
  if (isNew) {
    if (!hasFlag('--no-grace') && e.mtime && now - e.mtime <= GRACE_MS) {
      graceSuppressed += 1;
      continue;
    }
    violations.push({ item: scope === 'ws' ? 'I-1' : 'I-2', name, why: '基线后新增、非白名单非索引件' });
  }
}

// I-3 .bak 家族
const bakCount = listing.filter((e) => BAK_RE.test(e.name)).length;
const bakLimit = scope === 'ws' ? 3 : 2;
if (bakCount > bakLimit) hints.push(`I-3 .bak 家族 ${bakCount} 件 > 上限 ${bakLimit}（提示）`);

// I-4 长期未变过程件 / I-5 体量异常目录
for (const e of listing) {
  if (allow.has(e.name) || IGNORE.has(e.name) || INDEX_FILES.has(e.name)) continue;
  if (e.kind === 'dir') {
    const sz = dirSize(e.path);
    if (sz > I5_DIR_BYTES) hints.push(`I-5 目录 ${e.name} ${(sz / 1024 / 1024).toFixed(1)} MB > 50 MB（提示）`);
  } else if (e.mtime && now - e.mtime > I4_AGE_MS) {
    hints.push(`I-4 过程件 ${e.name} 未变超 30 天（提示，归档候选）`);
  }
}

// I-6 索引悬空链接（红）
const indexPath = join(root, 'INDEX.md');
if (existsSync(indexPath)) {
  const text = readFileSync(indexPath, 'utf8');
  const seen = new Set();
  for (const m of text.matchAll(/\]\(([^)#]+\.md)\)/g)) {
    const name = decodeURIComponent(m[1]);
    if (seen.has(name)) continue;
    seen.add(name);
    if (!existsSync(join(root, name))) violations.push({ item: 'I-6', name, why: `INDEX.md 悬空链接: ${name}` });
  }
}

// I-7 .DS_Store
if (listing.some((e) => e.name === '.DS_Store')) hints.push('I-7 根级存在 .DS_Store（提示）');

// ---------- report ----------
for (const v of violations) console.error(`NEW-UNLISTED ${v.name} (${v.item}, 告警) —— ${v.why}`);
for (const h of hints) console.log(`[hint] ${h}`);
if (graceSuppressed) console.log(`[hint] 24h 宽限期内的新增件 ${graceSuppressed} 件未告警（--no-grace 可关闭）`);

mkdirSync(join(root, 'tmp'), { recursive: true });
writeFileSync(baselinePath, JSON.stringify({
  asOf: baseline.asOf, updatedAt: new Date().toISOString(), scope,
  root: root.replaceAll('\\', '/'), entries: baselineEntries,
  lastRun: { at: new Date().toISOString(), violations: violations.length, hints: hints.length, graceSuppressed },
}, null, 2) + '\n');

if (violations.length) {
  console.error(`[check-root-hygiene] 红：${violations.length} 项新增越界（产物 ${baselinePath}）。分类处置，勿留未解释的红。`);
  process.exit(1);
}
console.log(`[check-root-hygiene] 绿：无新增越界（提示 ${hints.length} 条；产物 ${baselinePath}）`);
process.exit(0);
