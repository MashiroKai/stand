#!/usr/bin/env node
// pwa-manifest.test.mjs — 段 0 S0-5（2026-12-19）PWA 安装清单契约测试（node --test）
//
// 钉面：
//   ① src/main/resources/web/manifest.webmanifest 是合法 JSON，字段满足可安装形态
//      （name/short_name/start_url/display=standalone/background_color/theme_color/icons）；
//   ② icons 引用的图标文件在 web 根真实存在，且 sizes 声明与图片实际像素一致；
//   ③ index.html 含 <link rel="manifest" href="manifest.webmanifest">（相对路径，
//      / 与子路径部署同形）；
//   ④ build/web-dist 产物（若已构建）含 manifest.webmanifest 且 index.html 保留 link。
//
// Run: node --test scripts/tests/pwa-manifest.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const DIST = join(ROOT, 'build', 'web-dist');

function readManifest() {
  return JSON.parse(readFileSync(join(WEB, 'manifest.webmanifest'), 'utf8'));
}

test('manifest.webmanifest is valid JSON with installable fields', () => {
  const m = readManifest();
  assert.equal(typeof m.name, 'string');
  assert.ok(m.name.length > 0, 'name must be non-empty');
  assert.equal(typeof m.short_name, 'string');
  assert.ok(m.short_name.length > 0, 'short_name must be non-empty');
  assert.equal(typeof m.start_url, 'string');
  assert.ok(m.start_url.length > 0, 'start_url must be non-empty');
  assert.equal(m.display, 'standalone');
  assert.match(m.background_color, /^#[0-9a-fA-F]{6}$/);
  assert.match(m.theme_color, /^#[0-9a-fA-F]{6}$/);
  assert.ok(Array.isArray(m.icons) && m.icons.length >= 2, 'icons must include 192 and 512');
});

test('manifest icons exist on disk and match declared sizes', () => {
  const m = readManifest();
  for (const icon of m.icons) {
    assert.equal(typeof icon.src, 'string');
    assert.equal(icon.type, 'image/png');
    // favicon PNGs are 8-byte signature + IHDR width/height (big-endian).
    const file = join(WEB, icon.src);
    assert.ok(existsSync(file), `icon missing: ${icon.src}`);
    const buf = readFileSync(file);
    assert.equal(buf.subarray(1, 4).toString('ascii'), 'PNG', `${icon.src} must be a PNG`);
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    assert.equal(icon.sizes, `${w}x${h}`, `${icon.src} declared ${icon.sizes}, actual ${w}x${h}`);
    assert.notEqual(icon.purpose, 'maskable', 'favicon artwork exceeds the maskable safe zone — must not claim maskable');
  }
});

test('index.html links the manifest with a relative href', () => {
  const html = readFileSync(join(WEB, 'index.html'), 'utf8');
  assert.match(html, /<link\s+rel="manifest"\s+href="manifest\.webmanifest">/, 'index.html must carry the manifest link');
  assert.ok(!/href="\/manifest\.webmanifest"/.test(html), 'href must stay relative so subpath deploys resolve too');
});

test('build/web-dist carries the manifest and keeps the link when built', (t) => {
  if (!existsSync(join(DIST, 'index.html'))) {
    t.skip('build/web-dist not built yet (run node scripts/build-web.mjs first)');
    return;
  }
  assert.ok(existsSync(join(DIST, 'manifest.webmanifest')), 'build/web-dist/manifest.webmanifest missing');
  const html = readFileSync(join(DIST, 'index.html'), 'utf8');
  assert.match(html, /<link\s+rel="manifest"\s+href="manifest\.webmanifest">/);
});
