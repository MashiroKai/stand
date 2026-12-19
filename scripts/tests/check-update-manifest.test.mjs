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

test('ios buildNumber accepts non-negative integer too (官网同口径)；ios 不校验 sizeBytes', () => {
  const raw = JSON.parse(readFileSync(join(FIX, 'valid-full.json'), 'utf8'));
  raw.artifacts.mobile.ios.buildNumber = 42;
  delete raw.artifacts.mobile.ios.sizeBytes;
  assert.equal(validateUpdateManifest(raw).ok, true);
});

test('desktop sizeBytes / channel are required (对齐官网)', () => {
  const raw = JSON.parse(readFileSync(join(FIX, 'valid-full.json'), 'utf8'));
  delete raw.artifacts.desktop.win.sizeBytes;
  delete raw.artifacts.desktop.mac.channel;
  const result = validateUpdateManifest(raw);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((e) => e.rule).sort(), ['artifact-channel', 'artifact-size']);
});

test('unknown artifact keys are ignored (官网 schema 加法兼容)', () => {
  const raw = JSON.parse(readFileSync(join(FIX, 'valid-full.json'), 'utf8'));
  raw.artifacts.desktop.win.futureField = { anything: true };
  raw.artifacts.mobile.ios.extra = 'ignored';
  assert.equal(validateUpdateManifest(raw).ok, true);
});

test('交叉样例回归：对账里的 valid-full / valid-no-ui / valid-legacy 与官网同判定（均 valid）', () => {
  for (const name of ['valid-full.json', 'valid-no-ui.json', 'valid-legacy.json']) {
    const raw = JSON.parse(readFileSync(join(FIX, name), 'utf8'));
    assert.equal(validateUpdateManifest(raw).ok, true, `${name} must pass under aligned schema`);
  }
});

/** 若本机存在官网 schema 原件（只读），对全部夹具 + 真实清单做同判定回归；不存在则跳过。 */
const WEBSITE_SCHEMA_CANDIDATES = [
  process.env.UPDATES_SCHEMA_WEBSITE,
  'D:/stand/website/.stand/worktrees/app-stage1-device-kind-20261219/lib/updates-manifest-schema.mjs',
  'D:/stand/website/lib/updates-manifest-schema.mjs',
].filter(Boolean);
const websiteManifestCandidates = [
  'D:/stand/website/.stand/worktrees/app-stage1-device-kind-20261219/public/updates/manifest.json',
  'D:/stand/website/.stand/worktrees/app-stage1-device-kind-20261219/public/updates/manifest-beta.json',
].filter((p) => {
  try { readFileSync(p); return true; } catch { return false; }
});

test('交叉判定：stand 校验器与官网 schema 对同一份清单给出相同 ok 判定', async (t) => {
  let website = null;
  for (const p of WEBSITE_SCHEMA_CANDIDATES) {
    try {
      website = await import(new URL(`file:///${p.replace(/\\/g, '/')}`).href);
      break;
    } catch { /* try next */ }
  }
  if (!website || typeof website.validateUpdateManifest !== 'function') {
    t.skip('website updates-manifest-schema.mjs not available on this host');
    return;
  }
  const samples = [];
  for (const name of Object.keys(expected)) {
    samples.push([name, JSON.parse(readFileSync(join(FIX, name), 'utf8'))]);
  }
  for (const p of websiteManifestCandidates) {
    samples.push([p, JSON.parse(readFileSync(p, 'utf8'))]);
  }
  for (const [name, raw] of samples) {
    const a = validateUpdateManifest(raw);
    const b = website.validateUpdateManifest(raw);
    assert.equal(a.ok, b.ok, `${name}: stand ok=${a.ok} vs website ok=${b.ok}; stand errors=${JSON.stringify(a.errors)}; website errors=${JSON.stringify(b.errors)}`);
  }
});
