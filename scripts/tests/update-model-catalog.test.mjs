// update-model-catalog.test.mjs — 内置模型能力目录投影器单测（离线 fixture）。
// 覆盖：跳过含 `/` 的网关/转售商 id、大小写与数字间点号规范化、同键合并
// （context/maxOutput 首个非空、vision 任一 true）、vision 只写 true、排序与
// MIT 元数据、写前校验阈值。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG_LICENSE,
  CATALOG_SCHEMA,
  CATALOG_SOURCE_COPYRIGHT,
  DEFAULT_SOURCE_URL,
  diffModels,
  entryHasVision,
  normalizeModelId,
  parseArgs,
  projectCatalog,
  serializeCatalog,
  validateCatalog,
} from '../update-model-catalog.mjs';

const META = { fetchedAt: '2026-12-16', sourceSha256: 'a'.repeat(64) };

const fixture = () => ({
  // provider 键故意乱序：投影必须按 provider id 排序后合并，结果与键序无关。
  zeta: {
    models: {
      'Model-X': { limit: { output: 900 }, modalities: { input: ['image'] } },
      'glm-5.4': { limit: { context: 1048576, output: 131072 }, attachment: true },
    },
  },
  'openrouter-gateway': {
    models: {
      'anthropic/claude-sonnet-4.5': { limit: { context: 999, output: 1 }, attachment: true },
      'vendor/glm-5.4': { limit: { context: 1e9, output: 1e9 }, attachment: true },
    },
  },
  alpha: {
    models: {
      'Model-X': { limit: { context: 1000, output: 100 }, modalities: { input: ['text'] } },
      'Claude-Sonnet-4.5': {
        limit: { context: 200000, output: 64000 },
        modalities: { input: ['text', 'image'] },
      },
      'gpt-4o-mini': { limit: { context: 128000, output: 16384 }, modalities: { input: ['text'] } },
    },
  },
  beta: {
    models: {
      'model-x': { limit: { context: 7777, output: 8888 }, attachment: true },
    },
  },
});

test('normalizeModelId lowercases and converts digit dots only', () => {
  assert.equal(normalizeModelId('Claude-Sonnet-4.5'), 'claude-sonnet-4-5');
  assert.equal(normalizeModelId('  gpt-5.5 '), 'gpt-5-5');
  assert.equal(normalizeModelId('gpt-4o-mini'), 'gpt-4o-mini');
  assert.equal(normalizeModelId('gemini-3.6-flash'), 'gemini-3-6-flash');
  assert.equal(normalizeModelId('llama-3.3-70b-instruct'), 'llama-3-3-70b-instruct');
});

test('entryHasVision is true for image modality or attachment flag', () => {
  assert.equal(entryHasVision({ modalities: { input: ['text', 'image'] } }), true);
  assert.equal(entryHasVision({ attachment: true }), true);
  assert.equal(entryHasVision({ modalities: { input: ['text'] }, attachment: false }), false);
  assert.equal(entryHasVision({}), false);
  assert.equal(entryHasVision(null), false);
});

test('projection skips slash ids and normalizes keys', () => {
  const catalog = projectCatalog(fixture(), META);
  assert.deepEqual(Object.keys(catalog.models), [
    'claude-sonnet-4-5',
    'glm-5-4',
    'gpt-4o-mini',
    'model-x',
  ]);
  assert.equal(catalog.models['model-x'].context, 1000, 'first non-empty in sorted provider order (alpha)');
});

test('projection merges same key deterministically: first non-empty context/maxOutput, vision OR', () => {
  const catalog = projectCatalog(fixture(), META);
  // alpha 先于 beta/zeta：context=1000、maxOutput=100 来自 alpha（beta 的 7777/8888 不覆盖）；
  // vision 来自 beta（attachment）或 zeta（image），任一 true 即 true。
  assert.deepEqual(catalog.models['model-x'], { context: 1000, maxOutput: 100, vision: true });

  // 把 fixture 的键序反转，输出必须逐字节一致（排序确定）。
  const reversed = Object.fromEntries(Object.entries(fixture()).reverse());
  assert.equal(serializeCatalog(projectCatalog(reversed, META)), serializeCatalog(catalog));
});

test('first non-empty fills a missing field from a later provider', () => {
  const catalog = projectCatalog(
    {
      a: { models: { 'm-1': { limit: { context: 1000 } } } },
      b: { models: { 'm-1': { limit: { context: 2000, output: 300 } } } },
      c: { models: { 'm-1': { limit: { output: 400 } } } },
    },
    META
  );
  assert.deepEqual(catalog.models['m-1'], { context: 1000, maxOutput: 300 });
});

test('vision is written only when true and missing fields are omitted', () => {
  const catalog = projectCatalog(fixture(), META);
  assert.equal('vision' in catalog.models['gpt-4o-mini'], false);
  assert.deepEqual(catalog.models['gpt-4o-mini'], { context: 128000, maxOutput: 16384 });
  assert.equal(catalog.models['glm-5-4'].vision, true);
  const text = serializeCatalog(catalog);
  assert.equal(text.includes('"vision":false'), false);
  // 缺字段省略：构造只有 vision 的条目
  const onlyVision = projectCatalog({ p: { models: { 'v-1': { attachment: true } } } }, META);
  assert.deepEqual(onlyVision.models['v-1'], { vision: true });
});

test('output carries MIT metadata and sorted models', () => {
  const catalog = projectCatalog(fixture(), META);
  assert.equal(catalog.schema, CATALOG_SCHEMA);
  assert.equal(catalog.source, DEFAULT_SOURCE_URL);
  assert.equal(catalog.license, CATALOG_LICENSE);
  assert.equal(catalog.sourceCopyright, CATALOG_SOURCE_COPYRIGHT);
  assert.equal(catalog.fetchedAt, '2026-12-16');
  assert.equal(catalog.sourceSha256, 'a'.repeat(64));
  const ids = Object.keys(catalog.models);
  assert.deepEqual(ids, [...ids].sort());
});

test('validateCatalog enforces thresholds, sample keys, and entry shape', () => {
  const catalog = projectCatalog(fixture(), META);
  assert.throws(
    () => validateCatalog(catalog),
    /model count 4 < 1500/,
    'default threshold must reject a small fixture'
  );
  assert.doesNotThrow(() =>
    validateCatalog(catalog, { minCount: 4, requiredKeys: ['gpt-4o-mini', 'claude-sonnet-4-5'] })
  );
  assert.throws(
    () => validateCatalog(catalog, { minCount: 4, requiredKeys: ['missing-key'] }),
    /missing sample key: missing-key/
  );

  const withFalseVision = projectCatalog(fixture(), META);
  withFalseVision.models['gpt-4o-mini'].vision = false;
  assert.throws(
    () => validateCatalog(withFalseVision, { minCount: 1, requiredKeys: [] }),
    /vision must only appear as true/
  );

  const badMeta = projectCatalog(fixture(), { fetchedAt: '2026-12-16', sourceSha256: 'nope' });
  assert.throws(
    () => validateCatalog(badMeta, { minCount: 1, requiredKeys: [] }),
    /sourceSha256/
  );
});

test('diffModels reports added, removed and changed ids', () => {
  const previous = {
    models: { a: { context: 1 }, b: { context: 2 }, c: { context: 3 } },
  };
  const next = {
    models: { a: { context: 1 }, b: { context: 9 }, d: { context: 4 } },
  };
  const drift = diffModels(previous, next);
  assert.deepEqual(drift.added, ['d']);
  assert.deepEqual(drift.removed, ['c']);
  assert.deepEqual(drift.changed, ['b']);
  assert.equal(drift.oldCount, 3);
  assert.equal(drift.newCount, 3);
  assert.deepEqual(diffModels(next, next), { added: [], removed: [], changed: [], oldCount: 3, newCount: 3 });
});

test('parseArgs handles source/out/check and rejects unknown flags', () => {
  const parsed = parseArgs(['--source', 'x.json', '--out', 'y.json', '--check']);
  assert.equal(parsed.sourcePath, 'x.json');
  assert.equal(parsed.outPath, 'y.json');
  assert.equal(parsed.check, true);
  assert.throws(() => parseArgs(['--source']), /--source requires a path/);
  assert.throws(() => parseArgs(['--bogus']), /unknown argument: --bogus/);
});
