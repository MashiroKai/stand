// gen-root-whitelist.test.mjs — 名单生成/校验器契约测试（node --test）
// 覆盖：干净工作区 --write→--check 绿 / 非允许类漂移只出 [hint] 仍绿（C-1）/ 允许类漂移红（exit 1）
//       / 缺名单件 exit 2 / 引擎 trace 产锚（fake src）/ --source none 合法形态 / sha 规范形稳定。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'nebflow-tools', 'gen-root-whitelist.mjs');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'grw-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function run(root, args) {
  // 绿路径：成功时返回 stdout 字符串；失败时 execFileSync 抛错（测试即红）
  return execFileSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' });
}
function runFail(root, args) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

function fakeRepo(t) {
  const src = mkdtempSync(join(tmpdir(), 'grw-src-'));
  t.after(() => rmSync(src, { recursive: true, force: true }));
  mkdirSync(join(src, 'src', 'main', 'scala', 'nebflow'), { recursive: true });
  writeFileSync(join(src, 'src', 'main', 'scala', 'nebflow', 'P.scala'), [
    'object P:',
    '  val a = workspace / ".nebflow" / "agents"',
    '  val b = Paths.get(workspace, ".nebflow", "logs")',
    '  // comment: workspace / ".nebflow" / "commented" must NOT anchor',
    '  val c = dataRoot / "homeOnly"',
    '  val d = Paths.get(dataRoot, "homeLogs")',
  ].join('\n'));
  return src;
}

test('干净工作区：--write 生成名单，--check 绿（ws scope：ws 接收者产锚、home 接收者不计）', (t) => {
  const root = fixture(t);
  const src = fakeRepo(t);
  mkdirSync(join(root, 'agents'), { recursive: true });
  mkdirSync(join(root, 'logs'));
  mkdirSync(join(root, 'evidence'));
  const out = run(root, ['--scope', 'ws', '--source', src, '--write']);
  assert.match(out, /--write 完成/);
  assert.match(out, /allowSetSha256=/);
  const wl = JSON.parse(readFileSync(join(root, 'tools', 'root-whitelist.json'), 'utf8'));
  assert.equal(wl.schema, 'root-whitelist/1');
  assert.equal(wl.scope, 'ws');
  assert.ok(wl.whitelist.includes('agents'), 'ws 接收者 trace 到的 agents 应入名单');
  assert.ok(wl.entries.agents.anchors.some((a) => a.startsWith('src/main/scala/nebflow/P.scala:')), '锚点为 repo 相对路径');
  assert.ok(wl.entries.logs.class === 'ENGINE');
  assert.equal(wl.entries.evidence.class, 'PROCESS-DEST', 'ws 落位声明面=PROCESS-DEST');
  assert.equal(wl.entries.homeOnly, undefined, 'home 接收者（dataRoot）行的名字不进 ws 名单');
  assert.ok(!wl.whitelist.includes('homeOnly'));
  const chk = run(root, ['--scope', 'ws', '--source', src, '--check']);
  assert.match(chk, /--check 绿/);
});

test('home scope：dataRoot 接收者产锚（R1c/R1d）', (t) => {
  const root = fixture(t);
  const src = fakeRepo(t);
  mkdirSync(join(root, 'homeOnly'), { recursive: true });
  mkdirSync(join(root, 'homeLogs'));
  const out = run(root, ['--scope', 'home', '--source', src, '--write']);
  assert.match(out, /--write 完成/);
  const wl = JSON.parse(readFileSync(join(root, 'tools', 'root-whitelist-home.json'), 'utf8'));
  assert.equal(wl.scope, 'home');
  assert.ok(wl.whitelist.includes('homeOnly') && wl.whitelist.includes('homeLogs'), 'R1c/R1d 锚 home 名');
  assert.ok(wl.entries.homeOnly.source.startsWith('pattern:R1c+R1d'));
});

test('非允许类漂移（新落根的过程件）只出 [hint]，--check 仍绿（C-1 分层）', (t) => {
  const root = fixture(t);
  const src = fakeRepo(t);
  run(root, ['--scope', 'ws', '--source', src, '--write']);
  writeFileSync(join(root, '20261214_阶段笔记.md'), 'x');
  const r = runFail(root, ['--scope', 'ws', '--source', src, '--check']);
  assert.equal(r.code, 0, '非允许类漂移不判名单过期');
  assert.match(r.out, /\[hint\] 条目集漂移: 新增非允许类 20261214_阶段笔记\.md/);
});

test('允许类漂移：白名单缺失条目 ⇒ --check 红 exit 1 + missing 列表', (t) => {
  const root = fixture(t);
  const src = fakeRepo(t);
  run(root, ['--scope', 'ws', '--source', src, '--write']);
  mkdirSync(join(root, 'flows')); // 引擎将在 dataRoot 侧新认 flows；ws 侧 patterns 不认 ⇒ 用声明面更直接：
  // ws scope 下 flows 无 trace/声明 ⇒ PROCESS（非允许类）。改用可复现的允许类漂移：
  // 直接在名单中追加一个盘上不存在的 allow 名（模拟名单过期），判定 extra 路径。
  const wlPath = join(root, 'tools', 'root-whitelist.json');
  const wl = JSON.parse(readFileSync(wlPath, 'utf8'));
  wl.whitelist.push('ghost-entry');
  wl.allowSetSha256 = createHash('sha256').update([...wl.whitelist].sort().join('\n')).digest('hex');
  writeFileSync(wlPath, JSON.stringify(wl, null, 2));
  const r = runFail(root, ['--scope', 'ws', '--source', src, '--check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /extra: ghost-entry/);
});

test('缺名单件 ⇒ exit 2 可读错误（缺文件不静默）', (t) => {
  const root = fixture(t);
  const r = runFail(root, ['--scope', 'ws', '--source', 'none', '--check']);
  assert.equal(r.code, 2);
  assert.match(r.out, /名单件缺失/);
});

test('--source none：非引擎工作区合法形态（无 trace，仅声明/形态类）', (t) => {
  const root = fixture(t);
  mkdirSync(join(root, 'evidence'));
  writeFileSync(join(root, 'x.bak'), '');
  const out = run(root, ['--scope', 'ws', '--source', 'none', '--write']);
  assert.match(out, /--write 完成/);
  const wl = JSON.parse(readFileSync(join(root, 'tools', 'root-whitelist.json'), 'utf8'));
  assert.equal(wl.entries.evidence.class, 'PROCESS-DEST');
  assert.equal(wl.entries['x.bak'].class, 'JUNK');
  assert.ok(wl.whitelist.includes('evidence'));
  assert.ok(!wl.whitelist.includes('x.bak'), 'JUNK 不入白名单');
  assert.ok(wl.processEntries.includes('x.bak'));
  const chk = run(root, ['--scope', 'ws', '--source', 'none', '--check']);
  assert.match(chk, /--check 绿/);
});

test('sha 规范形：allowSetSha256 = sha256(排序名 \\n 连接，无尾换行)', (t) => {
  const root = fixture(t);
  run(root, ['--scope', 'ws', '--source', 'none', '--write']);
  const wl = JSON.parse(readFileSync(join(root, 'tools', 'root-whitelist.json'), 'utf8'));
  const expect = createHash('sha256').update(wl.whitelist.slice().sort().join('\n')).digest('hex');
  assert.equal(wl.allowSetSha256, expect);
  const expectAll = createHash('sha256')
    .update([...Object.keys(wl.entries)].sort().join('\n')).digest('hex');
  assert.equal(wl.entrySetSha256, expectAll);
});
