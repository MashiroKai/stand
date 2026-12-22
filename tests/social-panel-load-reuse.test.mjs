// 加速审计批 2026-12-22：社交渠道面板 30s 收敛复用窗的源契约。
// 房内既有风格 = source-contract（node --test 下直接对源文本断言）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const js = (f) =>
  readFileSync(join(here, '..', 'src', 'main', 'resources', 'web', 'js', f), 'utf8');

test('socialPanel.js: 30s converged reuse window gates the open leg', () => {
  const src = js('socialPanel.js');
  assert.match(src, /const SOCIAL_LOAD_REUSE_MS = 30000;/);
  // 开面板腿：窗内跳过整链（loadAll 不被调用），窗外才整链后台校真
  const open = src.match(/export function openSocialPanel\(\) \{[\s\S]*?\n\}/);
  assert.ok(open, 'openSocialPanel found');
  assert.match(open[0], /Date\.now\(\) - lastConvergedLoadAt >= SOCIAL_LOAD_REUSE_MS/);
  assert.match(open[0], /setBusy\(true\);\s*\n\s*loadAll\(\);/);
  // 跳过轮不置 busy（busy 严格先于 load 的纪律保持在闸内）
  const gateBody = open[0].match(/if \(Date\.now\(\) - lastConvergedLoadAt >= SOCIAL_LOAD_REUSE_MS\) \{[\s\S]*?\n  \}/);
  assert.ok(gateBody, 'reuse gate block found inside openSocialPanel');
  assert.ok(!/loadAll\(\);/.test(open[0].split('if (Date.now() - lastConvergedLoadAt')[0]), 'no loadAll call before the gate');
});

test('socialPanel.js: window only renews on a CONVERGED read (degraded round does not)', () => {
  const src = js('socialPanel.js');
  // 续窗与快照持久化同一条 if（同一收敛判据），退化轮两者都不发生
  const stamp = src.match(/if \(configReady && probesClean\) \{[\s\S]{0,500}?lastConvergedLoadAt = Date\.now\(\);/);
  assert.ok(stamp, 'converged-round stamp co-located with persistPanelCache gate');
  assert.match(stamp[0], /persistPanelCache\(\);/);
  // 快照持久化的裸单行形态不得回归（续窗必须留在同一收敛闸内）
  assert.doesNotMatch(src, /if \(configReady && probesClean\) persistPanelCache\(\);/);
});

test('socialPanel.js: explicit converge re-read leg stays ungated', () => {
  const src = js('socialPanel.js');
  // 扫描收敛后的重读（loadAll 的另一调用点）直接整链走，不被 30s 窗拦
  assert.match(src, /try \{ await loadAll\(\); \} finally \{ setBusy\(false\); \}/);
});
