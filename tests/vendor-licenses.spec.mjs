#!/usr/bin/env node
// vendor-licenses.spec.mjs — web/vendor 第三方库许可证与 vendorAssets 台账断言 (#5256)
//
// 验证 `src/main/resources/web/vendor/` 的随包第三方库均已在 `package.json.vendorAssets.assets`
// 登记，且每个库条目指向的许可证原文（或非开源品牌资产的来源说明）真实落盘、存在且非空；
// 同时要求 vendor 顶层文件与子目录都有对应台账条目，防止新增随包资产绕过登记。
//
// 运行：node tests/vendor-licenses.spec.mjs

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src/main/resources/web');
const VENDOR = join(WEB, 'vendor');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const assets = pkg.vendorAssets?.assets || {};

const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : ` — ${detail}`}`);
  return !!cond;
}
function licensePaths(entry) {
  const lf = entry.licenseFile;
  return Array.isArray(lf) ? lf : lf ? [lf] : [];
}
function nonEmptyFile(rel) {
  const file = join(WEB, rel);
  const st = statSync(file, { throwIfNoEntry: false });
  const text = st?.isFile() ? readFileSync(file, 'utf8') : '';
  return { ok: !!st?.isFile() && text.trim().length > 0, size: st?.size ?? 0 };
}

/* ── 1. 台账条目：资产存在；第三方库许可证文件存在且非空；非开源品牌资产有来源说明 ── */
for (const [asset, entry] of Object.entries(assets)) {
  const st = statSync(join(WEB, asset), { throwIfNoEntry: false });
  ok(`台账资产存在 ${asset}`, !!st && (st.isFile() || st.isDirectory()));

  if (entry.brandAsset === true && entry.licenseFile == null) {
    const basis = entry.licenseBasis || '';
    const check = basis ? nonEmptyFile(basis) : { ok: false, size: 0 };
    ok(`非开源品牌资产来源说明 ${asset} -> ${basis}`, check.ok, `size=${check.size}`);
    continue;
  }

  const paths = licensePaths(entry);
  const checks = paths.map((p) => ({ p, ...nonEmptyFile(p) }));
  ok(`许可证文件存在且非空 ${asset} -> ${paths.join(', ')}`,
    paths.length > 0 && checks.every((c) => c.ok),
    JSON.stringify(checks));
}

/* ── 2. 顶层覆盖：vendor 下每个顶层文件/目录都必须有台账条目（许可证/说明元文件除外） ── */
for (const ent of readdirSync(VENDOR, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
  if (ent.name.startsWith('LICENSE')) continue;
  if (ent.isDirectory()) {
    const prefix = `vendor/${ent.name}/`;
    ok(`vendor 目录已登记 ${prefix}`, Object.keys(assets).some((k) => k.startsWith(prefix)));
  } else if (ent.isFile()) {
    const key = `vendor/${ent.name}`;
    ok(`vendor 顶层文件已登记 ${key}`, Object.prototype.hasOwnProperty.call(assets, key));
  }
}

const failed = results.filter((r) => !r.pass);
console.log(`\n== ${results.length - failed.length}/${results.length} 项通过 ==`);
if (failed.length) {
  console.log('失败项：\n' + failed.map((f) => `  ✗ ${f.name} — ${f.detail}`).join('\n'));
  process.exit(1);
}
