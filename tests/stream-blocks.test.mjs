// stream-blocks.test.mjs — pure block-splitter unit tests for P0 streaming
// block-level freeze (#5183). No browser: loads the pure module as an ES module
// through a data URL so it also runs on Node 20 (repo has no "type":"module").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODULE_PATH = fileURLToPath(new URL('../src/main/resources/web/js/chat/streamBlocks.js', import.meta.url));
const source = readFileSync(MODULE_PATH, 'utf8');
const mod = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const { splitStreamBlocks, STREAM_TAIL_BLOCKS } = mod;

/** Slice source for each returned block, quoted for readable assertions. */
const slices = (text, from = 0) =>
  splitStreamBlocks(text, from).map((b) => text.slice(b.start, b.end));

test('blank lines split plain top-level blocks; slices cover the non-blank lines', () => {
  const text = '第一段\n\n第二段\n\n第三段\n';
  assert.deepEqual(slices(text), ['第一段\n', '第二段\n', '第三段\n']);
  const blocks = splitStreamBlocks(text);
  assert.ok(blocks.every((b) => !b.open));
  assert.equal(blocks.at(-1).end, text.length);
});

test('fenced code block with blank lines stays one atomic block (with info string)', () => {
  const text = '前文\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\n后文\n';
  assert.deepEqual(slices(text), ['前文\n', '```js\nconst a = 1;\n\nconst b = 2;\n```\n', '后文\n']);
});

test('uicard / mermaid fences are atomic even with narrow ~ fences', () => {
  const text = [
    'p1',
    '',
    '```uicard',
    '{"type":"kv"}',
    '',
    'body line after blank',
    '```',
    '',
    '```mermaid',
    'graph TD',
    '',
    'A-->B',
    '```',
    '',
    'p2',
    '',
  ].join('\n');
  assert.deepEqual(slices(text), [
    'p1\n',
    '```uicard\n{"type":"kv"}\n\nbody line after blank\n```\n',
    '```mermaid\ngraph TD\n\nA-->B\n```\n',
    'p2\n',
  ]);
});

test('an unclosed trailing fence is flagged open and never split from its content lines', () => {
  const text = 'p1\n\np2\n\n```ts\nline1\n\nline2\n';
  const blocks = splitStreamBlocks(text);
  assert.equal(blocks.length, 3);
  assert.equal(blocks.at(-1).open, true);
  assert.equal(text.slice(blocks.at(-1).start, blocks.at(-1).end), '```ts\nline1\n\nline2\n');
  assert.ok(blocks.slice(0, -1).every((b) => b.open === false));
});

test('loose list continues across a blank line (marker or indented continuation)', () => {
  const text = '- item A\n\n- item B\n\n  continued paragraph\n\noutside paragraph\n';
  assert.deepEqual(slices(text), [
    '- item A\n\n- item B\n\n  continued paragraph\n',
    'outside paragraph\n',
  ]);
});

test('blockquote across a blank quoted line stays one block', () => {
  const text = '> q1\n>\n> q2\n\nparagraph\n';
  assert.deepEqual(slices(text), ['> q1\n>\n> q2\n', 'paragraph\n']);
});

test('GFM table stays one block; following paragraph is a separate block', () => {
  const text = '| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n\n后文\n';
  assert.deepEqual(slices(text), ['| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n', '后文\n']);
});

test('display math block with blank lines is atomic (both $$ and \\[ forms)', () => {
  const dollar = 'p1\n\n$$\na + b\n\nc + d\n$$\n\np2\n';
  assert.deepEqual(slices(dollar), ['p1\n', '$$\na + b\n\nc + d\n$$\n', 'p2\n']);
  const bracket = 'p1\n\n\\[\na\n\nb\n\\]\n\np2\n';
  assert.deepEqual(slices(bracket), ['p1\n', '\\[\na\n\nb\n\\]\n', 'p2\n']);
});

test('indented code block keeps blank lines when the next non-blank line is still indented', () => {
  const text = '    code line 1\n\n    code line 2\n\nplain paragraph\n';
  assert.deepEqual(slices(text), ['    code line 1\n\n    code line 2\n', 'plain paragraph\n']);
});

test('raw HTML <pre> block spanning blank lines stays atomic', () => {
  const text = 'p1\n\n<pre>\nline\n\nline2\n</pre>\n\np2\n';
  assert.deepEqual(slices(text), ['p1\n', '<pre>\nline\n\nline2\n</pre>\n', 'p2\n']);
});

test('legacy <report> block spanning a blank line stays atomic', () => {
  const text = '<report>\nfirst\n\nsecond\n</report>\n\np2\n';
  assert.deepEqual(slices(text), ['<report>\nfirst\n\nsecond\n</report>\n', 'p2\n']);
});

test('a link reference definition does not block freezing later closed blocks', () => {
  const text = '[ref]: https://example.com\n\np1\n\n[a][ref]\n\np2\n\np3\n';
  assert.deepEqual(slices(text), [
    '[ref]: https://example.com\n',
    'p1\n',
    '[a][ref]\n',
    'p2\n',
    'p3\n',
  ]);
});

test('CRLF input produces exact source offsets and keeps blank lines inside fences', () => {
  const text = 'a\r\n\r\n```\r\nx\r\n\r\ny\r\n```\r\n\r\nb';
  const blocks = splitStreamBlocks(text);
  assert.deepEqual(blocks.map((b) => text.slice(b.start, b.end)), [
    'a\r\n',
    '```\r\nx\r\n\r\ny\r\n```\r\n',
    'b',
  ]);
});

test('fromOffset starts at a block boundary and returns offsets relative to full source', () => {
  const text = 'p1\n\np2\n\np3\n\np4\n';
  const first = splitStreamBlocks(text);
  const frozenEnd = first[0].end;
  const rest = splitStreamBlocks(text, frozenEnd);
  assert.ok(rest[0].start >= frozenEnd, 'leading blank separator lines are skipped, never inside a block');
  assert.deepEqual(rest.map((b) => text.slice(b.start, b.end)), ['p2\n', 'p3\n', 'p4\n']);
  assert.equal(STREAM_TAIL_BLOCKS, 2);
});

test('empty / whitespace-only / partial inputs are safe', () => {
  assert.deepEqual(splitStreamBlocks(''), []);
  assert.deepEqual(splitStreamBlocks('\n\n  \n'), []);
  assert.deepEqual(slices('   '), []);
  assert.deepEqual(slices('|'), ['|']);
});

test('inline code spanning backticks does not open a math block', () => {
  const text = 'text `$$` here\n\nnext paragraph\n';
  assert.deepEqual(slices(text), ['text `$$` here\n', 'next paragraph\n']);
});
