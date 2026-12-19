// check-update-manifest.test.mjs — 统一发布清单校验脚本单测（段 1 ③）。
// 覆盖：fixture 套件每条规则各有正反例；新增制品 sha256 必填；旧账 installSh/installPs1
// 的 null 合法；ui 引用完整性；新字段缺省可选；旧字段口径不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { validateUpdateManifest } from '../check-update-manifest.mjs';

const FIX = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'update-manifest');
const expected = JSON.parse(readFileSync(join(FIX, 'expected.json'), 'utf8'));

test('fixtures cover every expected case (valid + per-rule counterexamples)', () => {
  const files = readdirSync(FIX).filter((f) => f.endsWith('.json') && f !== 'expected.json').sort();
  assert.deepEqual(files, Object.keys(expected).sort(), 'expected.json must list every fixture');
  const valid = Object.values(expected).filter((e) => e.ok).length;
  assert.ok(valid >= 1, 'at least one positive fixture');
  assert.ok(Object.values(expected).some((e) => !e.ok && e.rule === 'new-artifact-sha-required'));
  assert.ok(Object.values(expected).some((e) => !e.ok && e.rule === 'new-artifact-sha-format'));
  assert.ok(Object.values(expected).some((e) => !e.ok && e.rule === 'ui-manifest-url'));
});

for (const [name, spec] of Object.entries(expected)) {
  test(`fixture ${name}`, () => {
    const raw = JSON.parse(readFileSync(join(FIX, name), 'utf8'));
    const result = validateUpdateManifest(raw);
    if (spec.ok) {
      assert.equal(result.ok, true, `${name} must pass, got: ${JSON.stringify(result.errors)}`);
    } else {
      assert.equal(result.ok, false, `${name} must fail`);
      const rules = result.errors.map((e) => e.rule);
      assert.ok(rules.includes(spec.rule), `${name}: expected rule ${spec.rule}, got ${JSON.stringify(rules)}`);
    }
  });
}

test('legacy installers with null sha256 stay legal (旧账不算新制品缺 sha)', () => {
  const raw = JSON.parse(readFileSync(join(FIX, 'valid-full.json'), 'utf8'));
  assert.equal(raw.artifacts.installSh.sha256, null);
  assert.equal(raw.artifacts.installPs1.sha256, null);
  assert.equal(validateUpdateManifest(raw).ok, true);
});

test('new fields are optional: legacy manifest without protocolVersion/ui/desktop/mobile passes', () => {
  const raw = JSON.parse(readFileSync(join(FIX, 'valid-legacy.json'), 'utf8'));
  assert.equal(raw.protocolVersion, undefined);
  assert.equal(raw.ui, undefined);
  assert.equal(raw.artifacts.desktop, undefined);
  assert.equal(raw.artifacts.mobile, undefined);
  assert.equal(validateUpdateManifest(raw).ok, true);
});

test('sha256 mismatch on a new artifact is rejected with the format rule', () => {
  const raw = JSON.parse(readFileSync(join(FIX, 'valid-full.json'), 'utf8'));
  raw.artifacts.desktop.win.sha256 = 'deadbeef';
  const result = validateUpdateManifest(raw);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((e) => e.rule), ['new-artifact-sha-format']);
});
