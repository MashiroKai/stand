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
.bubble::selection, .bubble ::selection,
.dropbox-msg .dropbox-msg-bubble::selection, .dropbox-msg .dropbox-msg-bubble ::selection {
  background: var(--nf-bub-ours-ink);
  color: var(--color-bubble-user);
}
.bubble.theirs::selection, .bubble.theirs ::selection,
.bubble.ai::selection, .bubble.ai ::selection,
.bubble.peer::selection, .bubble.peer ::selection,
.bubble.injected::selection, .bubble.injected ::selection {
  background: rgb(var(--st-brand-green) / 0.30);
  background: color-mix(in srgb, var(--st-bubble-user) 42%, transparent);
  color: inherit;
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

test('check-caret-selection-green: G5a requires the own-bubble inverted token pair', () => {
  // 整块缺失（改前状态回潮）→ 红
  const missing = auditWith({
    'src/main/resources/web/css/base.css': BASE_OK.replace(
      /\.bubble::selection[\s\S]*?color: var\(--color-bubble-user\);\n\}\n/, ''),
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.failures.some((f) => f.startsWith('G5a')));

  // 反转对被换成别色（如全局身份绿实色）→ 红
  const wrongPair = auditWith({
    'src/main/resources/web/css/base.css': BASE_OK.replace(
      'background: var(--nf-bub-ours-ink);', 'background: var(--color-primary);'),
  });
  assert.equal(wrongPair.ok, false);
  assert.ok(wrongPair.failures.some((f) => f.startsWith('G5a')));

  // 选区字色被摘掉（深墨选区底 + 继承深墨字 = 字不可见）→ 红
  const noColor = auditWith({
    'src/main/resources/web/css/base.css': BASE_OK.replace(
      / {2}background: var\(--nf-bub-ours-ink\);\n {2}color: var\(--color-bubble-user\);\n/,
      '  background: var(--nf-bub-ours-ink);\n'),
  });
  assert.equal(noColor.ok, false);
  assert.ok(noColor.failures.some((f) => f.startsWith('G5a')));
});

test('check-caret-selection-green: G5b requires the white-role tint restore with inherit', () => {
  // 恢复块缺失（白泡也吃反转对，破坏裁定 C 观感）→ 红
  const missing = auditWith({
    'src/main/resources/web/css/base.css': BASE_OK.replace(
      /\.bubble\.theirs::selection[\s\S]*?color: inherit;\n\}\n/, ''),
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.failures.some((f) => f.startsWith('G5b')));

  // 恢复块漏掉 color: inherit（绿字泄漏到白泡）→ 红
  const noInherit = auditWith({
    'src/main/resources/web/css/base.css': BASE_OK.replace('  color: inherit;\n}', '}'),
  });
  assert.equal(noInherit.ok, false);
  assert.ok(noInherit.failures.some((f) => f.startsWith('G5b')));
});
