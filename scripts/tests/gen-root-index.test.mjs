// gen-root-index.test.mjs — 根层索引生成/校验契约测试（node --test）
// 覆盖：--write→--check 绿 / 盘增 .md ⇒ missing 红 / 删 .md ⇒ extra 红 /
//       悬空链接红 / 缺 INDEX ⇒ exit 2 / INDEX.md 自身与非 .md 不入表。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'nebflow-tools', 'gen-root-index.mjs');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gri-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function run(root, args) {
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

test('--write 生成索引（root: ws 标记 + 条目表）；--check 绿', (t) => {
  const root = fixture(t);
  writeFileSync(join(root, '20261214_笔记.md'), 'x');
  writeFileSync(join(root, 'scratch.md'), 'x');
  writeFileSync(join(root, 'notes.txt'), 'x'); // 非 .md 不入表
  writeFileSync(join(root, '.hidden.md'), 'x'); // 隐藏不入表
  const out = run(root, ['--write']);
  assert.match(out, /--write 完成.*2 条目/);
  const idx = readFileSync(join(root, 'INDEX.md'), 'utf8');
  assert.match(idx, /root: ws/);
  assert.match(idx, /\| stage \|/);
  assert.match(idx, /\| live \|/);
  assert.ok(!idx.includes('notes.txt'));
  assert.match(run(root, ['--check']), /--check 绿：表内 2 条 = 根层 \.md 2 条/);
});

test('盘增 .md 未入表 ⇒ missing 红 exit 1；删盘上文件 ⇒ extra 红 exit 1', (t) => {
  const root = fixture(t);
  writeFileSync(join(root, 'a.md'), 'x');
  run(root, ['--write']);
  writeFileSync(join(root, 'b.md'), 'x');
  let r = runFail(root, ['--check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /missing: b\.md/);
  unlinkSync(join(root, 'b.md'));
  unlinkSync(join(root, 'a.md'));
  r = runFail(root, ['--check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /extra: a\.md/);
});

test('表内链接悬空（--write 后手改链接）⇒ 红 exit 1', (t) => {
  const root = fixture(t);
  writeFileSync(join(root, 'a.md'), 'x');
  run(root, ['--write']);
  const idxPath = join(root, 'INDEX.md');
  writeFileSync(idxPath, readFileSync(idxPath, 'utf8').replaceAll('a.md', 'gone.md'));
  const r = runFail(root, ['--check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /gone\.md/);
});

test('缺 INDEX ⇒ exit 2 可读错误（缺文件不静默）', (t) => {
  const root = fixture(t);
  const r = runFail(root, ['--check']);
  assert.equal(r.code, 2);
  assert.match(r.out, /索引件缺失/);
});
