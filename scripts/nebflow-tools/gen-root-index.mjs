#!/usr/bin/env node
// gen-root-index.mjs — 根层索引件生成/校验（CONVENTIONS §6.2(b)；GR9-a）
//
// 契约出处：
//   - <dataRoot>/docs/CONVENTIONS.md §6.2(b)：ws 根层索引由本脚本 --write 只读生成
//     （域 = 根层，root: ws；效力域 maxdepth=1）。索引/自述件 INDEX.md、README.md 是
//     根层仅有的两类非引擎允许件。
//   - <dataRoot>/docs/CONVENTIONS.md §6.5：索引新鲜度由 `gen-root-index.mjs --check` 覆盖
//     —— 表内条目集 vs 根层 `.md` 实数，缺/多即红（退出码 1）。
//   - 设计卡 v2 GR9-a：为 `<ws>/.nebflow/` 根层新建一份 INDEX（域 = `.nebflow` 根层，
//     `root: ws`），只读生成、不改任何文档本体。
//
// 语义：
//   --write  扫描根层 `.md`（不含 INDEX.md 自身、不含隐藏条目），生成/更新 <root>/INDEX.md。
//            只写索引件本身，不改名/不搬移/不插元数据头（只读生成纪律）。
//   --check  解析 INDEX.md 表内 doc 集合，与根层 `.md` 实数比对：缺（盘有表无）/多（表有盘无）
//            ⇒ 退出码 1 并逐条列出；表内链接目标不存在 ⇒ 悬空（红，退出码 1，同巡检 I-6）。
// 退出码：0 = 新鲜；1 = 缺/多/悬空；2 = 契约/环境错误（INDEX.md 缺失、根不存在等）。
// 用法：
//   node .nebflow/tools/gen-root-index.mjs --write
//   node .nebflow/tools/gen-root-index.mjs --check
//   node .nebflow/tools/gen-root-index.mjs --scope home --root <homeRoot> --write|--check

import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, join, dirname } from 'node:path';

const argv = process.argv.slice(2);
const getArg = (n) => { const i = argv.indexOf(n); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined; };
const hasFlag = (n) => argv.includes(n);

function fail(code, msg) {
  console.error(`[gen-root-index] ${msg}`);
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
if (!hasFlag('--write') && !hasFlag('--check')) fail(2, '缺动作：需 --write 或 --check（用法见头注释）');

const indexPath = join(root, 'INDEX.md');

function scanRootMd() {
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'INDEX.md' && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();
}

function classOf(name) {
  const m = name.match(/20\d{6}(?:_(\d{6}))?/);
  if (!m) return { class: 'live', time: null, timeSource: 'mtime' };
  const date = m[0].slice(0, 8);
  const time = m[1] ? `${date}T${m[1].slice(0, 2)}:${m[1].slice(2, 4)}:${m[1].slice(4, 6)}` : `${date}T00:00:00`;
  return { class: 'stage', time, timeSource: 'filename' };
}

if (hasFlag('--write')) {
  const files = scanRootMd();
  const rows = files.map((name) => {
    const { class: cls, time, timeSource } = classOf(name);
    let shown = time;
    if (!shown) {
      try { shown = statSync(join(root, name)).mtime.toISOString(); } catch { shown = 'unknown'; }
    }
    return { name, cls, shown, timeSource };
  });
  const lines = [
    `# ${scope === 'ws' ? '.nebflow' : 'home'} 根层索引（INDEX）`,
    '',
    `> 域根：\`${root.replaceAll('\\', '/')}\`（\`root: ${scope}\`）｜扫描根：同左｜效力域：maxdepth=1（CONVENTIONS §6.1）`,
    `> 本文件由 \`node .nebflow/tools/gen-root-index.mjs --write\` **只读生成**：只写本索引件，不改任何文档本体（不改名/不搬移/不插元数据头）。`,
    `> 新鲜度：\`node .nebflow/tools/gen-root-index.mjs --check\`（表内条目集 vs 根层 .md 实数，缺/多即红；CONVENTIONS §6.5）。`,
    `> 快照：asOf=${new Date().toISOString()}｜条目 **${rows.length}** 条｜扫描排除：INDEX.md 自身、隐藏条目、非 .md。`,
    '',
    `## 根层 .md 条目`,
    '',
    '| time | doc | class | time-source | root |',
    '|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.shown} | [${r.name}](${encodeURIComponent(r.name).replaceAll('%23', '%2523')}) | ${r.cls} | ${r.timeSource} | ${scope} |`),
    '',
  ];
  writeFileSync(indexPath, lines.join('\n'));
  console.log(`[gen-root-index] --write 完成：${indexPath}（${rows.length} 条目）`);
  process.exit(0);
}

// --check
if (!existsSync(indexPath)) {
  fail(2, `索引件缺失（契约错误，缺文件不静默）：${indexPath} —— 先 --write 生成`);
}
const text = readFileSync(indexPath, 'utf8');
const tableDocs = new Set();
for (const m of text.matchAll(/\]\(([^)#]+\.md)\)/g)) tableDocs.add(decodeURIComponent(m[1]));
const actual = new Set(scanRootMd());

const problems = [];
for (const name of [...actual].sort()) if (!tableDocs.has(name)) problems.push(`missing: ${name}（盘有表无）`);
for (const name of [...tableDocs].sort()) if (!actual.has(name)) {
  if (!existsSync(join(root, name))) problems.push(`extra: ${name}（表有盘无）`);
  else problems.push(`dangling-check: ${name}（链接目标存在性异常，同 I-6）`);
}
if (problems.length) {
  console.error('[gen-root-index] --check 红：索引与根层 .md 实数不一致 ⇒ --write 重生成');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`[gen-root-index] --check 绿：表内 ${tableDocs.size} 条 = 根层 .md ${actual.size} 条`);
process.exit(0);
