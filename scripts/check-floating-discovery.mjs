#!/usr/bin/env node
// Conservative change detector, not an inference of whether a positioned box
// is interactive chrome. Existing source is the review baseline; every new
// positioning selector or mobile DOM-construction line requires human review.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const web = 'src/main/resources/web';
// An explicit baseline is preferable in CI; locally compare against the
// integration branch. Missing refs must fail closed, never silently skip.
//
// Why the default baseline is the UNION OF ALL PARENTS rather than `HEAD^1`:
// a MERGE result is the union of its two sides, and every side was reviewed on
// its own road to the merge. `HEAD^1` is only the side that was merged INTO, so
// whatever the other side brought in reads as brand new against it. The real case
// (2026-11-19, landing the sync of `main` into `feat/base`, merge 7c8d05cfe,
// parents 2f11fb041 + 91dcb8ebc):
//   · web/css/searchField.css exists only on `main` ⇒ `git show HEAD^1:<it>`
//     fails ⇒ the whole file counted as "new" and the run hard-errored;
//   · web/css/ask.css and mobileLayer.css DO exist on `HEAD^1`, but `main`'s
//     version added rules ⇒ their already-reviewed `position:` rules were
//     reported as unreviewed additions.
// Pinning `FLOAT_DISCOVERY_BASE=main` cleared both, which is what told us the
// baseline derivation — not the tree — was wrong.
//
// So the default baseline of a file is every parent copy of it, compared together:
//   · ordinary commit — one parent, so behaviour is exactly the old `HEAD^1` one;
//   · merge commit    — content carried by either side counts as already reviewed;
//   · no parent has it — genuinely new file, empty baseline (unchanged semantic).
// The judgement itself is NOT relaxed: a candidate is still "added" only when it
// appears in NO parent copy, so anything that exists solely in the merge result
// (conflict resolution / evil merge) stays red. An explicit FLOAT_DISCOVERY_BASE
// is still a single ref with no fallback, so a file missing there keeps the empty
// baseline and the whole file stays flagged — the negative-control leg depends on
// that; do not turn it into a skip.
// Existence of `name` inside a commit is probed with `git cat-file -e`, never by
// parsing stderr: git translates "path … exists on disk, but not in <commit>"
// (the zh locale on this machine turned the old English-only regex into a hard
// error), and a localization must not decide whether the gate goes red.
function git(args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function baselineRefs() {
  const requested = process.env.FLOAT_DISCOVERY_BASE;
  if (requested) {
    const r = git(['rev-parse', '--verify', `${requested}^{commit}`]);
    if (r.status !== 0) throw new Error(`floating discovery baseline unavailable (${requested}): ${r.stderr.trim()}; set FLOAT_DISCOVERY_BASE to an available reviewed commit`);
    return [r.stdout.trim()];
  }
  // Comparing HEAD to itself would silently approve every committed addition on
  // the integration branch, so the baseline is always strictly older than HEAD.
  const r = git(['rev-list', '--parents', '-n', '1', 'HEAD']);
  if (r.status !== 0) throw new Error(`floating discovery baseline unavailable (HEAD parents): ${r.stderr.trim()}; set FLOAT_DISCOVERY_BASE to an available reviewed commit`);
  const [, ...parents] = r.stdout.trim().split(/\s+/);
  if (parents.length === 0) throw new Error('floating discovery baseline unavailable (HEAD has no parent commit): set FLOAT_DISCOVERY_BASE to an available reviewed commit');
  return parents;
}

// Baseline texts for `name`: every parent copy that exists. A parent lacking the
// file contributes nothing (that side never had those lines); when no parent has
// it the baseline is a single empty text = new file (unchanged semantic).
function baselineFor(name, refs) {
  const previous = [];
  for (const ref of refs) {
    if (git(['cat-file', '-e', `${ref}:${name}`]).status !== 0) continue;
    const r = git(['show', `${ref}:${name}`]);
    // The refs were verified above and cat-file says the path is there, so a
    // failing read is a real error and must stay one (fail closed).
    if (r.status !== 0) return { error: `${name}: cannot read discovery baseline ${ref}: ${r.stderr.trim()}` };
    previous.push(r.stdout);
  }
  return { previous: previous.length ? previous : [''] };
}
function files(dir, suffix) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p, suffix) : e.name.endsWith(suffix) ? [p] : [];
  });
}
export function cssCandidates(source) {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(m => {
    const pos = [...m[2].matchAll(/(?:^|;)\s*position\s*:\s*(fixed|absolute|sticky)\s*(?:!important)?\s*(?=;|$)/gi)];
    return pos.map(p => `${m[1].replace(/\s+/g, ' ').trim()} :: ${p[1].toLowerCase()}`);
  });
}
export function dynamicCandidates(source) {
  return source.split('\n').map(line => line.trim()).filter(line =>
    /(?:createElement(?:NS)?\s*\(|\.innerHTML\s*(?:\+?=)|\.insertAdjacentHTML\s*\(|\.outerHTML\s*=|\.className\s*=|\.classList\.(?:add|toggle)\s*\(|\.style\.(?:position|cssText)\s*=|\.style\.setProperty\s*\(\s*['"]position['"])/.test(line)
    && !/^(?:\/\/|\*|\/\*)/.test(line));
}
function added(current, old) {
  const counts = new Map();
  for (const x of old) counts.set(x, (counts.get(x) || 0) + 1);
  return current.filter(x => { const n = counts.get(x) || 0; if (n) { counts.set(x, n - 1); return false; } return true; });
}
// 已复核定位面登记表（人工复核通过的新增定位声明；每条精确匹配「文件 + 候选串」，
// 禁通配、禁关闸；新定位面仍须先人工评审再登记，未登记 = 红）。
// 登记写法沿用 scripts/check-floating-clearance.mjs 的 FIXED_HOST_ALLOW 具名放行先例。
export const REVIEWED_ADDITIONS = new Map([
  ['src/main/resources/web/css/lightbox.css|.nf-lightbox-topbar :: absolute',
    '归属：lightbox.js 查看器顶部动作条容器（台账 #5591，2026-12-20）——close/locate（左组）与 quote/fav/opentab/更多（右组）收进左右两组 flex，替代修前逐钮 absolute + right:16/54/92/128 手工档位（统一索引批加「定位到消息」后该体系到顶，作者报障按钮被挤掉）。挂在 .nf-lightbox 全屏浮层内、不随内容滚动；组间空档 pointer-events:none 让位遮罩点按关闭。'],
  ['src/main/resources/web/css/lightbox.css|.nf-lightbox-menu :: absolute',
    '归属：lightbox.js「更多」溢出菜单弹层（台账 #5591，2026-12-20）——宽度不足时收次级动作（下载），锚在 ⋯ 钮下右对齐；js 定位、ESC/外点收合，主动作永不入菜单。挂 .nf-lightbox 浮层内，不占文档流。'],
  ['src/main/resources/web/css/lightbox.css|.nf-archive-overlay :: fixed',
    '归属：chatArchiveWindow.js 只读归档窗口叠层（#nf-archive-overlay，挂 document.body 的独立模态面，不嵌 #chat）。理由：2026-12-18 任务 #5264 前端批 P6；覆盖视口并隔离原视图（#chat DOM/分页/滚动状态零触碰），关闭即卸载，内层消息列表自滚、不占页面滚动域。'],
  ['src/main/resources/web/css/chat.css|.wsp-mkdir-fab :: absolute',
    '归属：workspacePicker.js「选择工作区」面板左下「新建文件夹」纯图标 FAB 的桌面档座位（.wsp-list-wrap relative 包裹层内，悬浮在列表左下角上方，不占流）。理由：台账 #4651 方案 B（作者 2026-12-20 11:46 裁定「做，派单实施」）；列表滚动末距由 .wsp-list padding-bottom 让位（panel-spec §3.3），几何断言钉在 tests/workspace-picker-plan-b.spec.mjs T1。'],
  ['src/main/resources/web/css/mobileLayer.css|body.mobile-layer .wsp-overlay .wsp-foot :: sticky',
    '归属：「选择工作区」面板手机档底栏（铺满面 Sheet 内 sticky 悬浮条，短目录/长列表两态都贴视口底，透明→底色渐变 scrim，panel-spec §3.3.3 只许渐变遮罩）。理由：台账 #4651 方案 B「修溢出与 safe-area」；原流内尾行会随长列表滚出屏（主钮不可达），且原 .wsp-actions 选择器指向不存在节点 = safe-area 从未生效，本批修正锚点；断言钉在 tests/workspace-picker-plan-b.spec.mjs T5。'],
  ['src/main/resources/web/css/mobileLayer.css|body.mobile-layer .wsp-overlay .wsp-mkdir-fab :: fixed',
    '归属：「选择工作区」面板手机档左下 FAB（铺满面内锚视口左下，悬在 sticky 底栏上缘）。理由：台账 #4651 方案 B；底距 = --mtap + --ds-space-3 ×2 + --ds-space-4 缝 + env(safe-area-inset-bottom) 派生，不占页面滚动域（面板自滚、瞬态覆盖面）；断言钉在 tests/workspace-picker-plan-b.spec.mjs T5。'],
]);
export function audit({ content, previous, name, kind }) {
  const extract = kind === 'css' ? cssCandidates : dynamicCandidates;
  // `previous` is one baseline text, or one per merge parent: a candidate is
  // unreviewed only when none of the reviewed copies contains it.
  const prior = (Array.isArray(previous) ? previous : [previous]).flatMap(src => extract(src));
  return added(extract(content), prior)
    .filter(x => !REVIEWED_ADDITIONS.has(`${name}|${x}`))
    .map(x => `${name}: unreviewed ${kind === 'css' ? 'positioned selector' : 'dynamic DOM construction'}: ${x}`);
}
function run() {
  let refs;
  try { refs = baselineRefs(); } catch (error) { return [error.message]; }
  const css = files(join(root, web, 'css'), '.css');
  const js = files(join(root, web, 'js/mobile'), '.js');
  const errors = [];
  for (const path of [...css, ...js]) {
    const name = relative(root, path).split('\\').join('/');
    // Per-file baseline: every parent copy that exists, union-compared (see
    // baselineRefs — a merge parent may predate a file the other parent brought
    // in, and either side's reviewed content must count as already reviewed).
    const base = baselineFor(name, refs);
    if (base.error) { errors.push(base.error); continue; }
    errors.push(...audit({ name, kind: path.endsWith('.css') ? 'css' : 'js', content: readFileSync(path, 'utf8'), previous: base.previous }));
  }
  return errors;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = process.argv[2] === '--pair'
    ? audit({ kind: process.argv[3], name: process.argv[5], previous: readFileSync(process.argv[4], 'utf8'), content: readFileSync(process.argv[5], 'utf8') })
    : run();
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
  else console.log('floating discovery ratchet: PASS');
}
