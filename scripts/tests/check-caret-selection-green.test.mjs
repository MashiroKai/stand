import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCaretSelectionGreenAudit } from '../check-caret-selection-green.mjs';

const BASE_OK = `:root { --color-primary: #07c160; }
* { caret-color: var(--color-primary); }
:root :is(input, textarea, select) { caret-color: var(--color-primary); }
::selection {
  background: rgb(var(--st-brand-green) / 0.30);
  background: color-mix(in srgb, var(--st-bubble-user) 42%, transparent);
}
`;

function makeFixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caret-sel-gate-'));
  const writeRel = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  };
  writeRel('src/main/resources/web/css/base.css', BASE_OK);
  writeRel('src/main/resources/web/css/inputSurface.css', '.nf-field { caret-color: var(--color-primary); }\n');
  writeRel('src/main/resources/web/css/settingsRows.css', '.settings-row { caret-color: var(--color-primary); }\n');
  for (const [rel, content] of Object.entries(overrides)) writeRel(rel, content);
  return dir;
}

function auditWith(overrides) {
  const dir = makeFixture(overrides);
  try {
    return runCaretSelectionGreenAudit(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('check-caret-selection-green: real repository passes', () => {
  const res = runCaretSelectionGreenAudit();
  assert.equal(res.envError, false);
  assert.equal(res.ok, true, `Expected real repo to pass, got: ${res.failures.join('; ')}`);
});

test('check-caret-selection-green: compliant fixture passes (with and without fallback)', () => {
  assert.equal(auditWith({}).ok, true);
  const noFallback = auditWith({
    'src/main/resources/web/css/base.css': BASE_OK.replace(
      '  background: rgb(var(--st-brand-green) / 0.30);\n', ''),
  });
  assert.equal(noFallback.ok, true, noFallback.failures.join('; '));
});

test('check-caret-selection-green: rejects old solid identity green and wrong tints', () => {
  for (const body of [
    '::selection {\n  background: var(--color-primary);\n}\n',
    '::selection {\n  background: color-mix(in srgb, var(--st-bubble-user) 30%, transparent);\n}\n',
    '::selection {\n  background: color-mix(in srgb, var(--color-primary) 42%, transparent);\n}\n',
    '::selection {\n  background: #ff0000;\n  background: color-mix(in srgb, var(--st-bubble-user) 42%, transparent);\n}\n',
    '::selection {\n  background: color-mix(in srgb, var(--st-bubble-user) 42%, transparent);\n  color: #000;\n}\n',
  ]) {
    const res = auditWith({
      'src/main/resources/web/css/base.css': BASE_OK.replace(
        /::selection \{[\s\S]*?\}\n/, body),
    });
    assert.equal(res.ok, false, `Expected failure for:\n${body}`);
  }
});

test('check-caret-selection-green: rejects non-green caret in base or rollback files', () => {
  const baseBad = auditWith({
    'src/main/resources/web/css/base.css': BASE_OK.replace(
      '* { caret-color: var(--color-primary); }', '* { caret-color: var(--color-text); }'),
  });
  assert.equal(baseBad.ok, false);
  assert.ok(baseBad.failures.some((f) => f.startsWith('G2a')));

  const surfaceBad = auditWith({
    'src/main/resources/web/css/inputSurface.css': '.nf-field { caret-color: var(--color-text); }\n',
  });
  assert.equal(surfaceBad.ok, false);
  assert.ok(surfaceBad.failures.some((f) => f.startsWith('G4')));
});
