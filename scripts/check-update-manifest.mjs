#!/usr/bin/env node
// check-update-manifest.mjs — 统一发布清单 schema=1 加法扩展校验（段 1 ③，新 CI 静态检查）。
//
// 权威源（对照面）：stand-website `lib/updates-manifest-schema.mjs`（schema=1 旧规则）。
// 本脚本在 stand 仓实现「旧字段原样保留 + 新增字段加法扩展」的完整校验，给发布面与
// 段 2 壳检查更新接口的夹具兜底：
//   ① 旧字段原样保留：schema=1 门、channel / version / build / publishedAt /
//      releaseNotesUrl、artifacts.jar（https + 必填 sha256 + 正 sizeBytes）、
//      artifacts.installSh / installPs1 / msi（旧账 sha256 可为 null，不算错）；
//   ② 新字段可选（缺 ⇒ 不报错，加法演进）：
//        - protocolVersion（正协议号，整数 ≥ 1）
//        - minClientVersion（版本串，与 version 同形）
//        - ui { webFingerprint, manifestUrl, sha256 }
//        - artifacts.desktop { win, mac }
//        - artifacts.mobile { ios, android }
//   ③ 新增制品条目（desktop/mobile 的 win/mac/ios/android）必须带**非空 sha256**
//      （64 位小写十六进制；缺/null/空 ⇒ `new-artifact-sha-required`；格式非法 ⇒
//      `new-artifact-sha-format`）——旧账 installSh/installPs1 的 null 不受此条约束；
//   ④ 引用完整性：ui.manifestUrl / 制品 url 必须是非空且格式合法的 https URL；
//      ui.webFingerprint 非空（与官网同口径，无长度上限）；ui.sha256 必须是 64 位小写十六进制。
//   ⑤ 与官网 schema 同判定的必填规则（#5540 对齐）：desktop win/mac 的 sizeBytes 与
//      channel∈{stable,beta}；ios 的 buildNumber（非空 string 或非负整数；ios.sizeBytes
//      不校验）；android 的 sizeBytes；desktop/mobile 组声明则至少一个平台；
//      mirror.pointerTxt 为 https 且以 .txt 结尾；未知键忽略。
//
// 用法：
//   node scripts/check-update-manifest.mjs                 # CI 静态档：跑 fixtures 正反例套件
//   node scripts/check-update-manifest.mjs <manifest.json>...  # 校验实际清单文件（exit 1 = 红）
//   node scripts/check-update-manifest.mjs --json ...      # 机器可读输出
// 退出码：0 = 绿；1 = 红；2 = 用法/IO 错误。

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES_DIR = join(ROOT, 'scripts', 'tests', 'fixtures', 'update-manifest');

export const MANIFEST_SCHEMA_VERSION = 1;

const CHANNELS = new Set(['stable', 'beta']);
// 与官网 schema 同一版本形态：日历版 "2026.9.19" 与 semver-ish "1.4.1-beta.58"。
const VERSION_RE = /^[a-zA-Z0-9][a-zA-Z0-9.+-]{0,62}$/;
const BUILD_RE = /^[0-9a-f]{7,40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ISO_LIKE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const OLD_ARTIFACT_KEYS = ['jar', 'installSh', 'installPs1', 'msi'];
const NEW_ARTIFACT_PLATFORMS = {
  desktop: ['win', 'mac'],
  mobile: ['ios', 'android'],
};

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isVersionString(v) {
  return typeof v === 'string' && VERSION_RE.test(v) && v.includes('.') && !/^v\d/i.test(v);
}

function checkHttpsUrl(errors, rule, path, value, { suffix } = {}) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
    errors.push({ rule, path, message: 'must be a non-empty https URL string' });
    return;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    errors.push({ rule, path, message: `not a valid URL: ${JSON.stringify(value)}` });
    return;
  }
  if (parsed.protocol !== 'https:') {
    errors.push({ rule, path, message: `must be https (got ${parsed.protocol})` });
    return;
  }
  if (suffix && !parsed.pathname.endsWith(suffix)) {
    errors.push({ rule, path, message: `URL path must end with ${suffix}` });
  }
}

/** 旧账（jar / installSh / installPs1 / msi）的 sha256 规则：jar 必填，其余可 null。 */
function checkLegacySha256(errors, rule, path, value, { required }) {
  if (value === null || value === undefined) {
    if (required) errors.push({ rule, path, message: 'sha256 is required for this artifact' });
    return;
  }
  if (typeof value !== 'string' || !SHA256_RE.test(value)) {
    errors.push({ rule, path, message: 'sha256 must be 64 lowercase hex chars (or null)' });
  }
}

function checkLegacyArtifact(errors, path, key, value) {
  if (!isPlainObject(value)) {
    errors.push({ rule: 'old-artifact-shape', path, message: `artifact "${key}" must be an object` });
    return;
  }
  if (key === 'jar') {
    checkHttpsUrl(errors, 'old-artifact-url', `${path}.url`, value.url, { suffix: '.jar' });
    checkLegacySha256(errors, 'old-artifact-sha256', `${path}.sha256`, value.sha256, { required: true });
    if (!Number.isInteger(value.sizeBytes) || value.sizeBytes <= 0 || value.sizeBytes >= Number.MAX_SAFE_INTEGER) {
      errors.push({ rule: 'old-artifact-size', path: `${path}.sizeBytes`, message: 'must be a positive integer' });
    }
    return;
  }
  checkHttpsUrl(errors, 'old-artifact-url', `${path}.url`, value.url, { suffix: key === 'msi' ? '.msi' : undefined });
  checkLegacySha256(errors, 'old-artifact-sha256', `${path}.sha256`, value.sha256, { required: false });
}

/**
 * 新增制品条目的共用三项（对齐官网 `checkArtifact`）：
 *   · url 为非空合法 https；
 *   · sha256 必须非空且 64 位小写十六进制（旧账 null 不算）；
 *   · sizeBytes 必须为正整数（desktop/android 必填；ios 官网不校验）。
 */
function checkNewArtifactBase(errors, path, value, { requireSizeBytes }) {
  if (!isPlainObject(value)) {
    errors.push({ rule: 'artifact-shape', path, message: 'new artifact entry must be an object' });
    return;
  }
  checkHttpsUrl(errors, 'artifact-url', `${path}.url`, value.url);
  const sha = value.sha256;
  if (sha === null || sha === undefined || (typeof sha === 'string' && sha.trim() === '')) {
    errors.push({ rule: 'new-artifact-sha-required', path: `${path}.sha256`, message: 'new artifact entries must carry a non-empty sha256' });
  } else if (typeof sha !== 'string' || !SHA256_RE.test(sha)) {
    errors.push({ rule: 'new-artifact-sha-format', path: `${path}.sha256`, message: 'sha256 must be 64 lowercase hex chars' });
  }
  if (requireSizeBytes) {
    if (!Number.isInteger(value.sizeBytes) || value.sizeBytes <= 0 || value.sizeBytes >= Number.MAX_SAFE_INTEGER) {
      errors.push({ rule: 'artifact-size', path: `${path}.sizeBytes`, message: 'sizeBytes is required and must be a positive integer' });
    }
  }
}

/**
 * desktop 组（对齐官网 `checkDesktopArtifact`）：
 *   win/mac 在场项 = url + 必填 sha256 + 必填 sizeBytes + 必填 channel ∈ {stable, beta}；
 *   组声明则至少声明 win / mac 之一（否则 `artifact-group-empty`）。
 *   未知键（如 version）忽略 —— 与官网「unknown keys ignored」同一口径。
 */
function checkDesktopGroup(errors, path, value) {
  let entries = 0;
  for (const platform of NEW_ARTIFACT_PLATFORMS.desktop) {
    const entry = value[platform];
    if (entry === undefined) continue;
    entries += 1;
    const p = `${path}.${platform}`;
    checkNewArtifactBase(errors, p, entry, { requireSizeBytes: true });
    if (!isPlainObject(entry)) continue;
    if (entry.channel !== 'stable' && entry.channel !== 'beta') {
      errors.push({ rule: 'artifact-channel', path: `${p}.channel`, message: 'channel is required and must be "stable" or "beta"' });
    }
  }
  if (entries === 0) {
    errors.push({ rule: 'artifact-group-empty', path, message: 'must declare at least one of win / mac' });
  }
}

/**
 * mobile 组（对齐官网 `checkMobileArtifact`）：
 *   ios = url + 必填 sha256 + 必填 buildNumber（非空 string 或非负整数；官网不校验 ios.sizeBytes）；
 *   android = url + 必填 sha256 + 必填 sizeBytes；
 *   组声明则至少声明 ios / android 之一（否则 `artifact-group-empty`）。
 */
function checkMobileGroup(errors, path, value) {
  let entries = 0;
  const ios = value.ios;
  if (ios !== undefined) {
    entries += 1;
    const p = `${path}.ios`;
    checkNewArtifactBase(errors, p, ios, { requireSizeBytes: false });
    if (isPlainObject(ios)) {
      const bn = ios.buildNumber;
      const okBn =
        (typeof bn === 'string' && bn.trim() !== '') ||
        (typeof bn === 'number' && Number.isInteger(bn) && bn >= 0);
      if (!okBn) {
        errors.push({ rule: 'artifact-build-number', path: `${p}.buildNumber`, message: 'buildNumber is required and must be a non-empty string or non-negative integer' });
      }
    }
  }
  const android = value.android;
  if (android !== undefined) {
    entries += 1;
    checkNewArtifactBase(errors, `${path}.android`, android, { requireSizeBytes: true });
  }
  if (entries === 0) {
    errors.push({ rule: 'artifact-group-empty', path, message: 'must declare at least one of ios / android' });
  }
}

/**
 * 校验统一发布清单（schema=1 加法扩展）。
 * @param {unknown} raw JSON.parse 后的清单
 * @returns {{ok: boolean, errors: {rule: string, path: string, message: string}[], warnings: string[]}}
 */
export function validateUpdateManifest(raw) {
  /** @type {{rule: string, path: string, message: string}[]} */
  const errors = [];
  const warnings = [];

  if (!isPlainObject(raw)) {
    return { ok: false, errors: [{ rule: 'manifest-shape', path: 'manifest', message: 'must be a JSON object' }], warnings };
  }
  if (raw.schema !== MANIFEST_SCHEMA_VERSION) {
    errors.push({ rule: 'schema', path: 'schema', message: `expected ${MANIFEST_SCHEMA_VERSION}, got ${JSON.stringify(raw.schema)}` });
    return { ok: false, errors, warnings };
  }

  // ── 旧字段原样保留 ────────────────────────────────────────────────────
  if (typeof raw.channel !== 'string' || !CHANNELS.has(raw.channel)) {
    errors.push({ rule: 'old-channel', path: 'channel', message: `must be one of ${[...CHANNELS].join(' / ')}` });
  }
  if (!isVersionString(raw.version)) {
    errors.push({ rule: 'old-version', path: 'version', message: `must be a version string (multi-segment), got ${JSON.stringify(raw.version)}` });
  }
  if (typeof raw.build !== 'string' || !BUILD_RE.test(raw.build)) {
    errors.push({ rule: 'old-build', path: 'build', message: 'must be a git short sha (7-40 lowercase hex)' });
  }
  if (typeof raw.publishedAt !== 'string' || !ISO_LIKE_RE.test(raw.publishedAt) || Number.isNaN(Date.parse(raw.publishedAt))) {
    errors.push({ rule: 'old-publishedAt', path: 'publishedAt', message: 'must be an ISO-8601 timestamp' });
  }
  if (raw.releaseNotesUrl !== undefined) {
    checkHttpsUrl(errors, 'old-release-notes-url', 'releaseNotesUrl', raw.releaseNotesUrl);
  }
  if (!isPlainObject(raw.artifacts)) {
    errors.push({ rule: 'old-artifacts', path: 'artifacts', message: 'must be an object' });
  } else {
    if (raw.artifacts.jar === undefined) {
      errors.push({ rule: 'old-artifact-required', path: 'artifacts.jar', message: 'required (the engine distribution)' });
    }
    for (const key of OLD_ARTIFACT_KEYS) {
      if (raw.artifacts[key] !== undefined) checkLegacyArtifact(errors, `artifacts.${key}`, key, raw.artifacts[key]);
    }
    // ── 新字段：客户端制品（必填项对齐官网 schema；组声明至少一个平台）──
    for (const [group, checkGroup] of [['desktop', checkDesktopGroup], ['mobile', checkMobileGroup]]) {
      const block = raw.artifacts[group];
      if (block === undefined) continue; // 新字段可选
      if (!isPlainObject(block)) {
        errors.push({ rule: 'artifact-shape', path: `artifacts.${group}`, message: 'must be an object' });
        continue;
      }
      checkGroup(errors, `artifacts.${group}`, block);
    }
  }

  if (raw.minCompatibleEngine !== undefined) {
    if (!isVersionString(raw.minCompatibleEngine)) {
      errors.push({ rule: 'min-compatible-engine', path: 'minCompatibleEngine', message: 'must be a version string' });
    }
  } else {
    warnings.push('minCompatibleEngine: absent — auto-update floor is unset');
  }

  // ── 新字段：协议号 / 兼容窗口下界 ────────────────────────────────────
  if (raw.protocolVersion !== undefined) {
    if (!Number.isInteger(raw.protocolVersion) || raw.protocolVersion < 1) {
      errors.push({ rule: 'protocol-version', path: 'protocolVersion', message: 'must be an integer >= 1' });
    }
  }
  if (raw.minClientVersion !== undefined) {
    if (!isVersionString(raw.minClientVersion)) {
      errors.push({ rule: 'min-client-version', path: 'minClientVersion', message: 'must be a version string' });
    }
  }

  // ── 新字段：ui 块（引用完整性）────────────────────────────────────────
  if (raw.ui !== undefined) {
    if (!isPlainObject(raw.ui)) {
      errors.push({ rule: 'ui-shape', path: 'ui', message: 'must be an object' });
    } else {
      if (typeof raw.ui.webFingerprint !== 'string' || raw.ui.webFingerprint.trim() === '') {
        errors.push({ rule: 'ui-web-fingerprint', path: 'ui.webFingerprint', message: 'must be a non-empty string' });
      }
      checkHttpsUrl(errors, 'ui-manifest-url', 'ui.manifestUrl', raw.ui.manifestUrl);
      if (raw.ui.sha256 === null || raw.ui.sha256 === undefined || typeof raw.ui.sha256 !== 'string' || !SHA256_RE.test(raw.ui.sha256)) {
        errors.push({ rule: 'ui-sha256', path: 'ui.sha256', message: 'must be 64 lowercase hex chars' });
      }
    }
  }

  // ── mirror（对齐官网：pointerTxt 必须 https 且以 .txt 结尾；缺席只告警）──
  if (raw.mirror !== undefined) {
    if (!isPlainObject(raw.mirror) || typeof raw.mirror.pointerTxt !== 'string') {
      errors.push({ rule: 'mirror-pointer-txt', path: 'mirror.pointerTxt', message: 'must be a https URL string' });
    } else {
      checkHttpsUrl(errors, 'mirror-pointer-txt', 'mirror.pointerTxt', raw.mirror.pointerTxt, { suffix: '.txt' });
    }
  } else {
    warnings.push('mirror: absent — legacy OSS txt fallback is unset');
  }

  return { ok: errors.length === 0, errors, warnings };
}

// ── CLI ────────────────────────────────────────────────────────────────

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** CI 静态档：跑 fixtures 正反例套件（expected.json 声明每个夹具期望）。 */
function runFixtureSuite() {
  const expectedPath = join(FIXTURES_DIR, 'expected.json');
  const expected = readJson(expectedPath);
  const files = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json') && f !== 'expected.json').sort();
  const listed = Object.keys(expected).filter((k) => k !== '_comment').sort();
  const problems = [];
  for (const f of files) if (!listed.includes(f)) problems.push(`fixture ${f} missing from expected.json`);
  for (const f of listed) if (!files.includes(f)) problems.push(`expected.json lists missing fixture ${f}`);
  let passed = 0;
  for (const name of listed) {
    const spec = expected[name];
    const raw = readJson(join(FIXTURES_DIR, name));
    const result = validateUpdateManifest(raw);
    if (spec.ok === true) {
      if (!result.ok) problems.push(`${name}: expected valid, got errors: ${result.errors.map((e) => `[${e.rule}] ${e.path}: ${e.message}`).join('; ')}`);
      else passed++;
    } else {
      const rules = new Set(result.errors.map((e) => e.rule));
      if (result.ok) problems.push(`${name}: expected invalid (${spec.rule}), but passed`);
      else if (spec.rule && !rules.has(spec.rule)) problems.push(`${name}: expected rule ${spec.rule}, got [${[...rules].join(', ')}]`);
      else passed++;
    }
  }
  if (problems.length) {
    for (const p of problems) console.error(`FAIL ${p}`);
    return 1;
  }
  console.log(`ok update-manifest fixtures: ${passed}/${listed.length} cases passed`);
  return 0;
}

function main(argv) {
  const jsonOut = argv.includes('--json');
  const paths = argv.filter((a) => !a.startsWith('--'));
  if (jsonOut) {
    // 静默模式只输出最终 JSON（供机器消费）。
  }
  if (paths.length === 0) {
    return runFixtureSuite();
  }
  let failures = 0;
  const report = [];
  for (const p of paths) {
    const abs = resolve(p);
    let result;
    try {
      result = validateUpdateManifest(readJson(abs));
    } catch (e) {
      failures++;
      report.push({ file: p, ok: false, errors: [{ rule: 'io', path: p, message: String(e.message || e) }] });
      continue;
    }
    if (!result.ok) failures++;
    report.push({ file: p, ok: result.ok, errors: result.errors, warnings: result.warnings });
    if (!jsonOut) {
      if (result.ok) {
        console.log(`ok   ${p}`);
      } else {
        console.error(`FAIL ${p}`);
        for (const e of result.errors) console.error(`  [${e.rule}] ${e.path}: ${e.message}`);
      }
    }
  }
  if (jsonOut) console.log(JSON.stringify({ ok: failures === 0, report }, null, 2));
  return failures ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`check-update-manifest ERROR: ${e.message}`);
    process.exitCode = 2;
  }
}
