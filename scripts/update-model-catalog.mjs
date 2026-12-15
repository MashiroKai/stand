#!/usr/bin/env node
// update-model-catalog.mjs — 内置模型能力目录（model-catalog.json）生成/校验脚本。
//
// 性质：开发期离线工具（非运行期）。运行期 `ModelCatalog` 只读打包进 classpath 的
// `src/main/resources/model-catalog.json`，不联网、不自动更新。
//
// 数据来源：models.dev — https://models.dev/api.json
// 许可证：MIT License，Copyright (c) 2025 models.dev。
// 输出的目录 JSON 元数据保留 `"license":"MIT"` 与
// `"sourceCopyright":"Copyright (c) 2025 models.dev"`，随包分发即满足 MIT 的版权与
// 许可声明要求；不打包 OpenRouter 等无随附许可的响应数据。
//
// 投影规则（与 ModelCatalog.candidateKeys 配套）：
//   - 跳过 id 含 `/` 的网关/转售商条目（查询期会逐级剥离厂商前缀，避免转售商数值
//     覆盖厂商目录）；
//   - id 小写，数字间点号 → 连字符（`claude-sonnet-4.5` → `claude-sonnet-4-5`）；
//   - 同键合并：context / maxOutput 取首个非空，vision 任一 true 即 true；
//   - vision 只在 true 时写（缺省 = 未标注，不写 false）；缺字段省略；
//   - provider 按 id 排序后合并（顺序确定，输出可复现），models 按规范 id 排序输出；
//   - 写前做 schema 与数量阈值校验（id 数 ≥ 1500，抽样必含 gpt-5-5 /
//     claude-sonnet-4-6 / gemini-3-6-flash）。
//
// 用法：
//   node scripts/update-model-catalog.mjs
//       拉 https://models.dev/api.json → 投影 → 覆盖写 src/main/resources/model-catalog.json
//   node scripts/update-model-catalog.mjs --check
//       只比对不写：打印漂移摘要；无漂移 exit 0，有漂移 exit 1
//   node scripts/update-model-catalog.mjs --source ./api.json [--out ./catalog.json]
//       离线/复核：读本地 api.json（同样做 sha256 与投影）
//
// Exit codes: 0 = 成功/无漂移；1 = --check 发现漂移；2 = 用法/输入/校验错误。

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = resolve(SCRIPT_DIR, '..');
export const DEFAULT_SOURCE_URL = 'https://models.dev/api.json';
export const DEFAULT_OUT_PATH = join(REPO_ROOT, 'src', 'main', 'resources', 'model-catalog.json');
export const CATALOG_SCHEMA = 1;
export const CATALOG_LICENSE = 'MIT';
export const CATALOG_SOURCE_COPYRIGHT = 'Copyright (c) 2025 models.dev';
export const MIN_MODEL_COUNT = 1500;
export const REQUIRED_SAMPLE_KEYS = ['gpt-5-5', 'claude-sonnet-4-6', 'gemini-3-6-flash'];

/** 规范 id：去空白、小写、数字间点号转连字符（非数字间点不动）。 */
export function normalizeModelId(rawId) {
  return String(rawId).trim().toLowerCase().replace(/(\d)\.(?=\d)/g, '$1-');
}

/** 识图判定：modalities.input 含 image，或 attachment === true。 */
export function entryHasVision(model) {
  if (!model || typeof model !== 'object') return false;
  if (model.attachment === true) return true;
  const input = model.modalities && model.modalities.input;
  return Array.isArray(input) && input.includes('image');
}

function positiveInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;
}

// ── 投影 ──────────────────────────────────────────────────────────────────

/**
 * 把 models.dev api.json 投影成目录对象。
 * @param {object} apiJson models.dev api.json 解析后的对象
 * @param {{fetchedAt?: string, sourceSha256?: string, source?: string}} meta
 */
export function projectCatalog(apiJson, { fetchedAt = today(), sourceSha256 = '', source = DEFAULT_SOURCE_URL } = {}) {
  if (!apiJson || typeof apiJson !== 'object' || Array.isArray(apiJson)) {
    throw new Error('source is not a provider-keyed JSON object');
  }
  const models = new Map();
  for (const providerId of Object.keys(apiJson).sort()) {
    const provider = apiJson[providerId];
    const providerModels = provider && provider.models;
    if (!providerModels || typeof providerModels !== 'object' || Array.isArray(providerModels)) continue;
    for (const modelKey of Object.keys(providerModels).sort()) {
      const model = providerModels[modelKey];
      if (!model || typeof model !== 'object') continue;
      const rawId = typeof model.id === 'string' && model.id ? model.id : modelKey;
      if (rawId.includes('/')) continue;
      const id = normalizeModelId(rawId);
      if (!id) continue;
      let entry = models.get(id);
      if (!entry) {
        entry = { context: undefined, maxOutput: undefined, vision: false };
        models.set(id, entry);
      }
      const context = positiveInt(model.limit && model.limit.context);
      const maxOutput = positiveInt(model.limit && model.limit.output);
      if (entry.context === undefined && context !== undefined) entry.context = context;
      if (entry.maxOutput === undefined && maxOutput !== undefined) entry.maxOutput = maxOutput;
      if (entryHasVision(model)) entry.vision = true;
    }
  }
  const projectedModels = {};
  for (const id of [...models.keys()].sort()) {
    const entry = models.get(id);
    const out = {};
    if (entry.context !== undefined) out.context = entry.context;
    if (entry.maxOutput !== undefined) out.maxOutput = entry.maxOutput;
    if (entry.vision) out.vision = true;
    projectedModels[id] = out;
  }
  return {
    schema: CATALOG_SCHEMA,
    source,
    license: CATALOG_LICENSE,
    sourceCopyright: CATALOG_SOURCE_COPYRIGHT,
    fetchedAt,
    sourceSha256,
    models: projectedModels,
  };
}

/** 本地日期 YYYY-MM-DD（用系统时钟实读，不写死日期）。 */
export function today(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// ── 校验 ──────────────────────────────────────────────────────────────────

/**
 * 写前校验：schema/元数据/数量阈值/抽样键/条目形状。失败抛 Error（列出全部问题）。
 */
export function validateCatalog(catalog, { minCount = MIN_MODEL_COUNT, requiredKeys = REQUIRED_SAMPLE_KEYS } = {}) {
  const errors = [];
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    throw new Error('catalog is not a JSON object');
  }
  if (catalog.schema !== CATALOG_SCHEMA) errors.push(`schema must be ${CATALOG_SCHEMA}, got ${JSON.stringify(catalog.schema)}`);
  if (catalog.license !== CATALOG_LICENSE) errors.push(`license must be ${CATALOG_LICENSE}`);
  if (catalog.sourceCopyright !== CATALOG_SOURCE_COPYRIGHT) errors.push('sourceCopyright missing or wrong');
  if (typeof catalog.source !== 'string' || !catalog.source) errors.push('source missing');
  if (typeof catalog.fetchedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(catalog.fetchedAt)) {
    errors.push('fetchedAt must be YYYY-MM-DD');
  }
  if (typeof catalog.sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(catalog.sourceSha256)) {
    errors.push('sourceSha256 must be 64 lowercase hex chars');
  }
  const models = catalog.models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) {
    errors.push('models must be an object');
    throw new Error(`catalog validation failed:\n  - ${errors.join('\n  - ')}`);
  }
  const ids = Object.keys(models);
  if (ids.length < minCount) errors.push(`model count ${ids.length} < ${minCount}`);
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(models, key)) errors.push(`missing sample key: ${key}`);
  }
  for (const id of ids) {
    if (id.includes('/')) {
      errors.push(`model id contains '/': ${id}`);
      continue;
    }
    if (id !== normalizeModelId(id)) errors.push(`model id not normalized: ${id}`);
    const entry = models[id];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`entry is not an object: ${id}`);
      continue;
    }
    for (const field of ['context', 'maxOutput']) {
      if (field in entry && positiveInt(entry[field]) === undefined) errors.push(`${id}.${field} must be a positive integer`);
    }
    if ('vision' in entry && entry.vision !== true) errors.push(`${id}.vision must only appear as true`);
    for (const field of Object.keys(entry)) {
      if (!['context', 'maxOutput', 'vision'].includes(field)) errors.push(`${id} has unknown field: ${field}`);
    }
  }
  if (errors.length) throw new Error(`catalog validation failed:\n  - ${errors.join('\n  - ')}`);
  return catalog;
}

// ── 序列化 / 源读取 ────────────────────────────────────────────────────────

export function serializeCatalog(catalog) {
  return `${JSON.stringify(catalog)}\n`;
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function readSource({ sourcePath } = {}) {
  if (sourcePath) {
    const abs = resolve(sourcePath);
    if (!existsSync(abs)) throw new Error(`--source not found: ${abs}`);
    const raw = readFileSync(abs);
    return { raw, origin: abs };
  }
  let response;
  try {
    response = await fetch(DEFAULT_SOURCE_URL, {
      redirect: 'follow',
      signal: AbortSignal.timeout(60_000),
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    throw new Error(`fetch ${DEFAULT_SOURCE_URL} failed: ${error.message}`);
  }
  if (!response.ok) throw new Error(`fetch ${DEFAULT_SOURCE_URL} failed: HTTP ${response.status}`);
  const raw = Buffer.from(await response.arrayBuffer());
  return { raw, origin: DEFAULT_SOURCE_URL };
}

// ── 漂移比对 ──────────────────────────────────────────────────────────────

/** 比较两份目录的 models 数据，返回 id 级漂移摘要。 */
export function diffModels(existing, next) {
  const oldModels = (existing && existing.models) || {};
  const newModels = (next && next.models) || {};
  const oldIds = Object.keys(oldModels);
  const newIds = Object.keys(newModels);
  const oldSet = new Set(oldIds);
  const newSet = new Set(newIds);
  const added = newIds.filter((id) => !oldSet.has(id));
  const removed = oldIds.filter((id) => !newSet.has(id));
  const changed = newIds.filter((id) => oldSet.has(id) && JSON.stringify(oldModels[id]) !== JSON.stringify(newModels[id]));
  return { added, removed, changed, oldCount: oldIds.length, newCount: newIds.length };
}

// ── CLI ───────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const options = { sourcePath: '', outPath: DEFAULT_OUT_PATH, check: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') options.check = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--source') {
      i += 1;
      if (i >= argv.length) throw new Error('--source requires a path');
      options.sourcePath = argv[i];
    } else if (arg === '--out') {
      i += 1;
      if (i >= argv.length) throw new Error('--out requires a path');
      options.outPath = argv[i];
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function usage() {
  return [
    'usage: node scripts/update-model-catalog.mjs [--source <api.json>] [--out <path>] [--check]',
    `  default source: ${DEFAULT_SOURCE_URL}`,
    `  default out:    ${DEFAULT_OUT_PATH}`,
  ].join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error(usage());
    return 2;
  }
  if (options.help) {
    console.log(usage());
    return 0;
  }
  let apiJson;
  let raw;
  let origin;
  try {
    ({ raw, origin } = await readSource({ sourcePath: options.sourcePath }));
    apiJson = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    console.error(`update-model-catalog: ${error.message}`);
    return 2;
  }
  const sourceSha256 = sha256Hex(raw);
  let catalog;
  try {
    const existing = existsSync(options.outPath) ? JSON.parse(readFileSync(options.outPath, 'utf8')) : null;
    const fetchedAt = options.check && existing && typeof existing.fetchedAt === 'string' ? existing.fetchedAt : today();
    // source 元数据沿用现有文件里的值（若存在），否则用默认 models.dev 地址。
    const source = existing && typeof existing.source === 'string' ? existing.source : DEFAULT_SOURCE_URL;
    catalog = projectCatalog(apiJson, { fetchedAt, sourceSha256, source });
    if (options.check) {
      if (!existing) {
        console.log(`catalog missing: ${options.outPath}`);
        return 1;
      }
      const drift = diffModels(existing, catalog);
      const shaChanged = existing.sourceSha256 !== catalog.sourceSha256;
      const clean = drift.added.length === 0 && drift.removed.length === 0 && drift.changed.length === 0;
      console.log(
        `check: ${clean ? 'no drift' : 'DRIFT'} | ids ${drift.oldCount} -> ${drift.newCount} | ` +
          `added=${drift.added.length} removed=${drift.removed.length} changed=${drift.changed.length} | ` +
          `sourceSha256=${shaChanged ? `${existing.sourceSha256} -> ${catalog.sourceSha256}` : 'same'}`
      );
      if (drift.added.length) console.log(`  added: ${drift.added.slice(0, 20).join(', ')}${drift.added.length > 20 ? ' …' : ''}`);
      if (drift.removed.length) console.log(`  removed: ${drift.removed.slice(0, 20).join(', ')}${drift.removed.length > 20 ? ' …' : ''}`);
      if (drift.changed.length) console.log(`  changed: ${drift.changed.slice(0, 20).join(', ')}${drift.changed.length > 20 ? ' …' : ''}`);
      return clean ? 0 : 1;
    }
    validateCatalog(catalog);
    const serialized = serializeCatalog(catalog);
    writeFileSync(options.outPath, serialized, 'utf8');
    console.log(
      `wrote ${options.outPath} | ids=${Object.keys(catalog.models).length} bytes=${Buffer.byteLength(serialized)} ` +
        `fetchedAt=${catalog.fetchedAt} sourceSha256=${catalog.sourceSha256} source=${origin}`
    );
    return 0;
  } catch (error) {
    console.error(`update-model-catalog: ${error.message}`);
    return 2;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (invokedPath && import.meta.url === invokedPath) {
  const code = await main();
  process.exitCode = code;
}
