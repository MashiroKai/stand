// code-toolbar-diff.test.mjs — pure-Node unit tests for P1-A (#5182):
//   1. diffRender.js shared source: diffStats / diffFileLabel / renderDiffFenceBody
//      (same row classes as the review faces, HTML escaped, trailing newline safe).
//   2. vendored highlight.js build: 42-language subset registers the P1-A
//      additions (scala/dart/dockerfile/powershell/gradle/protobuf) plus the
//      baseline languages (toml via ini, swift, kotlin ...) and highlights.
//   3. package.json vendor ledger matches the committed bundle (sha256/bytes).
// No browser: loads the ES module through a data URL and the IIFE bundle in vm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const DIFF_PATH = fileURLToPath(new URL('../src/main/resources/web/js/diffRender.js', import.meta.url));
const diffSrc = readFileSync(DIFF_PATH, 'utf8');
const diffMod = await import(`data:text/javascript;base64,${Buffer.from(diffSrc).toString('base64')}`);
const { looksLikeUnifiedDiff, diffFileLabel, diffStats, renderDiffFenceBody, parseUnifiedDiff } = diffMod;

const HLJS_PATH = fileURLToPath(new URL('../src/main/resources/web/vendor/highlight.min.js', import.meta.url));
const PKG_PATH = fileURLToPath(new URL('../package.json', import.meta.url));

const SAMPLE_DIFF = [
  '--- a/utils.js',
  '+++ b/utils.js',
  '@@ -1,2 +1,2 @@',
  '-const a = 1;',
  '+const a = 2;',
  ' unchanged',
  '',
].join('\n');

test('diffStats / diffFileLabel: counts + file strip git a//b/ prefix, trailing newline ignored', () => {
  const s = diffStats(SAMPLE_DIFF);
  assert.deepEqual(s, { added: 1, removed: 1, file: 'utils.js' });
  assert.equal(diffFileLabel('--- a/src/x.scala\n+++ b/src/x.scala\n@@ -1 +1 @@\n-a\n+b'), 'src/x.scala');
  assert.equal(diffFileLabel('--- /dev/null\n+++ b/new.js\n@@ -0,0 +1 @@\n+x'), 'new.js');
  assert.equal(diffFileLabel('--- "a/sp ace.js"\t2026-01-01\n+++ "b/sp ace.js"\t2026-01-02\n@@ -1 +1 @@\n-a\n+b'), 'sp ace.js');
  // added/removed content lines starting with ++/-- after a hunk are not headers
  assert.equal(diffFileLabel('--- a/f\n+++ b/f\n@@ -1 +1 @@\n--- not a header\n+++ nope'), 'f');
  assert.equal(diffFileLabel('@@ -1 +1 @@\n-a\n+b'), '');
});

test('looksLikeUnifiedDiff: requires a hunk header', () => {
  assert.equal(looksLikeUnifiedDiff(SAMPLE_DIFF), true);
  assert.equal(looksLikeUnifiedDiff('-old\n+new\n'), false);
});

test('renderDiffFenceBody reuses the shared diff row classes and escapes HTML', () => {
  const html = renderDiffFenceBody('--- a/f\n+++ b/f\n@@ -1 +1 @@\n-<b>x</b>\n+<i>y</i>\n');
  assert.match(html, /class="nf-diff"/);
  assert.match(html, /nf-diff-body/);
  assert.match(html, /nf-diff-hunk/);
  assert.match(html, /class="nf-diff-row nf-diff-del">-&lt;b&gt;x&lt;\/b&gt;<\/div>/);
  assert.match(html, /class="nf-diff-row nf-diff-add">\+&lt;i&gt;y&lt;\/i&gt;<\/div>/);
  // trailing newline of the fence payload does not become an extra empty row
  assert.equal((html.match(/nf-diff-row/g) || []).length, parseUnifiedDiff('--- a/f\n+++ b/f\n@@ -1 +1 @@\n-<b>x</b>\n+<i>y</i>').length);
  // a single trailing newline is not a content line
  const withNl = renderDiffFenceBody('@@ -1 +1 @@\n-a\n+b\n');
  assert.equal((withNl.match(/nf-diff-row/g) || []).length, 3);
});

test('vendored highlight.js bundle registers the P1-A languages and highlights them', () => {
  const code = readFileSync(HLJS_PATH, 'utf8');
  const ctx = {};
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const hljs = ctx.hljs;
  assert.ok(hljs && typeof hljs.highlight === 'function', 'hljs global present');
  assert.equal(hljs.versionString, '11.10.0');
  for (const lang of [
    'scala', 'dart', 'dockerfile', 'powershell', 'gradle', 'protobuf',
    'toml', 'swift', 'kotlin', 'bash', 'javascript', 'typescript', 'diff', 'yaml', 'json', 'python',
  ]) {
    assert.ok(hljs.getLanguage(lang), `language registered: ${lang}`);
  }
  assert.equal(hljs.listLanguages().length, 42);
  const scala = hljs.highlight('object Main { def main(args: Array[String]) = println("hi") }', { language: 'scala' });
  assert.match(scala.value, /hljs-keyword/);
  assert.match(scala.value, /hljs-string/);
  const dart = hljs.highlight('void main() { var x = 1; print(x); }', { language: 'dart' });
  assert.match(dart.value, /hljs-keyword/);
});

test('package.json vendor ledger matches the highlight.min.js bundle', () => {
  const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
  const entry = pkg.vendorAssets && pkg.vendorAssets.assets && pkg.vendorAssets.assets['vendor/highlight.min.js'];
  assert.ok(entry, 'vendor/highlight.min.js ledger entry exists');
  const bytes = readFileSync(HLJS_PATH);
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.equal(entry.sha256, sha);
  assert.equal(entry.bytes, bytes.length);
  assert.equal(entry.version, '11.10.0');
  assert.equal(entry.build, 'scripts/build-vendor-highlight.mjs');
});
