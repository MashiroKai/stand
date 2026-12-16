import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  runDiffDesignSingleSourceAudit,
  REQUIRED_TOKENS,
} from '../check-diff-design-single-source.mjs';

function makeFixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-design-single-source-'));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  };
  write('src/main/resources/web/js/diffView/index.js', 'export async function mountDiff(host, opts = {}) {}\n');
  write('src/main/resources/web/js/diffRender.js',
    'export function renderFileChangesHtml(p) { return ""; }\nexport function inlineDiffClass(kind) { return kind === "add" ? "nf-dv-inline-add" : "nf-dv-inline-del"; }\n');
  write('src/main/resources/web/js/askEditReview.js',
    "import { mountDiff } from './diffView/index.js';\nmountDiff(document.body, {});\n");
  write('src/main/resources/web/js/diffCanvas.js',
    "import { mountDiff } from './diffView/index.js';\nmountDiff(document.body, {});\n");
  write('src/main/resources/web/js/diffView.js',
    "import { renderFileChangesHtml } from './diffRender.js';\nrenderFileChangesHtml({});\n");
  write('src/main/resources/web/js/diffEditReview.js',
    "import { inlineDiffClass } from './diffRender.js';\nconst cls = inlineDiffClass('add');\n");
  write('src/main/resources/web/css/diffView.css', [
    '.nf-dv { background: var(--nf-dv-bg); border: 1px solid var(--nf-dv-border); }',
    '.nf-diff-add { background: var(--nf-dv-add-bg); }',
    '.nf-diff-del { background: var(--nf-dv-del-bg); }',
    '.nf-diff-hunk { background: var(--nf-dv-hunk-bg); }',
    '.nf-dv-inline-add { background: var(--nf-dv-add-bg); color: var(--nf-dv-add-fg); }',
    '.nf-dv-inline-del { background: var(--nf-dv-del-bg); color: var(--nf-dv-del-fg); }',
  ].join('\n'));
  write('src/main/resources/web/css/stand-tokens.css',
    REQUIRED_TOKENS.map((t) => `${t}: #000;`).join('\n') + '\n');
  for (const [rel, content] of Object.entries(overrides)) write(rel, content);
  return dir;
}

test('check-diff-design-single-source: real repository passes', () => {
  const res = runDiffDesignSingleSourceAudit();
  assert.equal(res.ok, true, `Expected real repo to pass, got: ${res.errors.slice(0, 8).join('; ')}`);
  assert.ok(res.checkedJs > 100 && res.checkedCss > 20);
});

test('check-diff-design-single-source: compliant fixture passes', () => {
  const dir = makeFixture();
  try {
    const res = runDiffDesignSingleSourceAudit(dir);
    assert.equal(res.ok, true, `Unexpected errors: ${res.errors.join('; ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-diff-design-single-source: blocks a second diff row DOM/style implementation', () => {
  const dir = makeFixture({
    'src/main/resources/web/js/diffEditReview.js': [
      "const row = document.createElement('div');",
      "row.className = 'nf-de-line nf-de-line-add';",
    ].join('\n'),
    'src/main/resources/web/css/boundDoc.css': [
      '.nf-de-line-add { background: rgba(22, 163, 74, 0.13); color: #166534; }',
      '.my-diff-row-del { color: #991b1b; }',
    ].join('\n'),
  });
  try {
    const res = runDiffDesignSingleSourceAudit(dir);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('S2') && e.includes('inlineDiffClass')));
    assert.ok(res.errors.some((e) => e.includes('S3') && e.includes('nf-de-line')));
    assert.ok(res.errors.some((e) => e.includes('S4') && e.includes('nf-de-line-add')));
    assert.ok(res.errors.some((e) => e.includes('S4') && e.includes('my-diff-row-del')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-diff-design-single-source: blocks a second inline document-flow highlight class implementation', () => {
  const dir = makeFixture({
    'src/main/resources/web/js/diffEditReview.js': [
      "import { inlineDiffClass } from './diffRender.js';",
      "inlineDiffClass('add');",
      "const inline = 'nf-dv-inline-add';",
    ].join('\n'),
    'src/main/resources/web/css/boundDoc.css': [
      '.nf-dv-inline-del { background: rgba(220, 38, 38, 0.12); color: #991b1b; }',
    ].join('\n'),
  });
  try {
    const res = runDiffDesignSingleSourceAudit(dir);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('S3') && e.includes('nf-dv-inline-add')));
    assert.ok(res.errors.some((e) => e.includes('S4') && e.includes('nf-dv-inline-del')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-diff-design-single-source: blocks hardcoded color literals in diff consumer JS', () => {
  const dir = makeFixture({
    'src/main/resources/web/js/diffEditReview.js':
      "import { inlineDiffClass } from './diffRender.js';\ninlineDiffClass('add');\nconst tint = '#166534';\n",
  });
  try {
    const res = runDiffDesignSingleSourceAudit(dir);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('S5') && e.includes('#166534')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
