// check-root-hygiene.test.mjs — 根目录巡检契约测试（node --test）
// 覆盖：首跑写基线 exit 0 / 干净复跑 exit 0 / 新增越界 exit 1 + NEW-UNLISTED 可读清单 /
//       24h 宽限抑制与 --no-grace / I-3 .bak 家族提示 / I-6 悬空链接红 /
//       缺名单件 exit 2 / 巡检产物落 tmp/。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'nebflow-tools', 'check-root-hygiene.mjs');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'crh-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tools'));
  return root;
}

function writeWhitelist(root, names) {
  writeFileSync(join(root, 'tools', 'root-whitelist.json'), JSON.stringify({
    schema: 'root-whitelist/1', scope: 'ws', whitelist: names, entries: {},
  }));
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

test('首跑只写基线 exit 0；干净复跑 exit 0；产物落 tmp/', (t) => {
  const root = fixture(t);
  writeWhitelist(root, ['logs']);
  mkdirSync(join(root, 'logs'));
  writeFileSync(join(root, 'INDEX.md'), '# idx\n');
  const out = run(root, []);
  assert.match(out, /基线已写入/);
  assert.equal(runFail(root, []).code, 0);
  assert.match(run(root, []), /绿：无新增越界/);
  const artifact = JSON.parse(readFileSync(join(root, 'tmp', 'root-hygiene.json'), 'utf8'));
  assert.equal(artifact.lastRun.violations, 0);
  assert.ok(existsSync(join(root, 'tmp', 'root-hygiene.json')));
});

test('基线后新增非白名单件 ⇒ exit 1 + NEW-UNLISTED 可读违规清单', (t) => {
  const root = fixture(t);
  writeWhitelist(root, ['logs']);
  run(root, []);
  const rogue = join(root, 'rogue.log');
  writeFileSync(rogue, 'hi');
  utimesSync(rogue, new Date(Date.now() - 3 * 24 * 3600 * 1000), new Date(Date.now() - 3 * 24 * 3600 * 1000));
  const r = runFail(root, []);
  assert.equal(r.code, 1);
  assert.match(r.out, /NEW-UNLISTED rogue\.log \(I-1, 告警\)/);
});

test('24h 宽限：新件不告警 exit 0；--no-grace 关闭宽限 ⇒ exit 1', (t) => {
  const root = fixture(t);
  writeWhitelist(root, []);
  run(root, []);
  writeFileSync(join(root, 'mid-batch.log'), 'x'); // mtime=now，落在宽限内
  assert.equal(runFail(root, []).code, 0);
  assert.match(run(root, []), /宽限期内的新增件 1 件未告警/);
  const r = runFail(root, ['--no-grace']);
  assert.equal(r.code, 1);
  assert.match(r.out, /NEW-UNLISTED mid-batch\.log/);
});

test('I-3：.bak 家族超限出提示但不红；I-6：INDEX 悬空链接 ⇒ exit 1', (t) => {
  const root = fixture(t);
  writeWhitelist(root, []);
  run(root, []);
  for (const n of ['a.bak', 'b.bak', 'c.bak', 'd.bak']) writeFileSync(join(root, n), '');
  const out = run(root, []);
  assert.match(out, /\[hint\] I-3 \.bak 家族 4 件 > 上限 3/);
  assert.equal(runFail(root, []).code, 0, '提示不红');

  writeFileSync(join(root, 'INDEX.md'), '# idx\n- [gone.md](gone.md)\n');
  const r = runFail(root, []);
  assert.equal(r.code, 1);
  assert.match(r.out, /I-6/);
  assert.match(r.out, /gone\.md/);
});

test('缺名单件 ⇒ exit 2 可读 blocker（不静默跳过契约）', (t) => {
  const root = fixture(t);
  const r = runFail(root, []);
  assert.equal(r.code, 2);
  assert.match(r.out, /名单件缺失/);
  assert.match(r.out, /gen-root-whitelist\.mjs/);
});
