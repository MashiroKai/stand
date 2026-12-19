// clientVersionGate.test.mjs — 客户端版本握手判定面（js/clientVersionGate.js）单测。
// 覆盖段 1 ① 前端半边：「窗口内静默 / 超窗只读+置顶升级 / 老引擎退回既有可关提示 /
// 不可判定不降级」；版本号单一真源（前端只读注入值）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  COMPAT_KEY,
  DISMISSED_KEY,
  evaluateUpgradeHint,
} from '../../src/main/resources/web/js/clientVersionGate.js';

const OWN = '2026.11.28-beta.1';
// 与引擎 `ClientVersionHandshake.compatJson` 同形的新引擎回包（窗口在场）。
const NEW_COMPAT = {
  min: '2026.10.1',
  latest: OWN,
  reported: '2026.9.1',
  upgrade: true,
  protocolVersion: 1,
  minCompatibleEngine: '2026.10.1',
  window: { min: '2026.10.1', latest: OWN, minorVersions: 2 },
};

function silentField(v) {
  return { show: v.show, readOnly: v.readOnly, legacy: v.legacy, min: v.min, reported: v.reported };
}

test('版本号单一真源：前端三个新模块里没有手写版本串', () => {
  // 版本只许来自引擎注入的 window.__NF_CLIENT_VERSION__（serve 时取 VERSION）；
  // 这里钉「前端版本握手族模块不含版本字面量」——代码里不许出现 `数字.数字` 形态常量。
  for (const rel of ['clientVersionGate.js', 'clientHandshake.js', 'clientReadOnly.js']) {
    const src = readFileSync(
      new URL(`../../src/main/resources/web/js/${rel}`, import.meta.url),
      'utf8'
    );
    // 去掉注释再判：注释里可以举例子，代码里不许。
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(code, /\b\d+\.\d+/, `${rel} 不得手写版本串（只读注入值）`);
  }
});

test('protocol literals match the engine side (single-source spelling)', () => {
  assert.equal(COMPAT_KEY, 'clientCompat');
  assert.equal(DISMISSED_KEY, 'nf.clientUpgrade.dismissed');
});

test('in-window client (upgrade=false): silent — 窗口内静默', () => {
  const payload = {
    [COMPAT_KEY]: {
      ...NEW_COMPAT,
      reported: OWN,
      min: '2026.10.1',
      upgrade: false,
    },
  };
  const v = evaluateUpgradeHint(payload, OWN, null);
  assert.equal(v.show, false);
  assert.equal(v.readOnly, false);
  assert.equal(v.legacy, false);
  assert.deepEqual(silentField(v), { show: false, readOnly: false, legacy: false, min: '', reported: '' });
});

test('out-of-window (new engine, window present): pinned upgrade + read-only degradation', () => {
  const v = evaluateUpgradeHint({ [COMPAT_KEY]: NEW_COMPAT }, '2026.9.1', null);
  assert.equal(v.show, true);
  assert.equal(v.readOnly, true, '超窗 ⇒ 只读降级');
  assert.equal(v.legacy, false);
  assert.equal(v.min, '2026.10.1');
  assert.equal(v.latest, OWN);
  assert.equal(v.reported, '2026.9.1');
  assert.equal(v.protocolVersion, 1, '协议号与握手回包读数一致');
  assert.equal(v.minCompatibleEngine, '2026.10.1');
  assert.deepEqual(v.window, { min: '2026.10.1', latest: OWN, minorVersions: 2 });
});

test('out-of-window is NOT dismissible (置顶升级入口不可被旧档位消掉)', () => {
  const v = evaluateUpgradeHint({ [COMPAT_KEY]: NEW_COMPAT }, '2026.9.1', '2026.10.1');
  assert.equal(v.show, true);
  assert.equal(v.readOnly, true, '已读档位只服务老引擎提示，不解除只读降级');
});

test('upgrade restores writability: after upgrade upgrade=false ⇒ readOnly=false', () => {
  const upgraded = { [COMPAT_KEY]: { ...NEW_COMPAT, reported: OWN, upgrade: false } };
  const v = evaluateUpgradeHint(upgraded, OWN, '2026.10.1');
  assert.equal(v.readOnly, false);
  assert.equal(v.show, false);
});

test('legacy engine (no window key): dismissible notice, no read-only degradation', () => {
  const legacyCompat = { min: OWN, latest: OWN, reported: '2020.1.1', upgrade: true };
  const v = evaluateUpgradeHint({ [COMPAT_KEY]: legacyCompat }, '2020.1.1', null);
  assert.equal(v.show, true);
  assert.equal(v.legacy, true);
  assert.equal(v.readOnly, false, '老引擎无窗口声明 ⇒ 不降级只读');
  assert.equal(v.min, OWN);
  assert.equal(v.reported, '2020.1.1');
  assert.equal(v.window, null);
  // 已读档位 = 同档不再出现；新档再提示（既有行为保留）
  assert.equal(evaluateUpgradeHint({ [COMPAT_KEY]: legacyCompat }, '2020.1.1', OWN).show, false);
  assert.equal(evaluateUpgradeHint({ [COMPAT_KEY]: legacyCompat }, '2020.1.1', '2026.01.01').show, true);
});

test('old engine (no readout) / old server: silent', () => {
  for (const payload of [{}, { status: 'ok', version: OWN }, null, undefined, { [COMPAT_KEY]: 'nope' }]) {
    const v = evaluateUpgradeHint(payload, OWN, null);
    assert.equal(v.show, false);
    assert.equal(v.readOnly, false);
  }
});

test('no own version (page served by an engine that injects none): never sends / never degrades', () => {
  const payload = { [COMPAT_KEY]: NEW_COMPAT };
  for (const own of [undefined, '', '   ']) {
    const v = evaluateUpgradeHint(payload, own, null);
    assert.equal(v.show, false);
    assert.equal(v.readOnly, false);
  }
});

test('defensive: upgrade=true without a min cannot degrade ⇒ silent', () => {
  const v = evaluateUpgradeHint({ [COMPAT_KEY]: { upgrade: true } }, OWN, null);
  assert.equal(v.show, false);
  assert.equal(v.readOnly, false);
});

test('只认服务端判定：upgrade 非 true（缺键/字符串）都不提示、不降级', () => {
  assert.equal(evaluateUpgradeHint({ [COMPAT_KEY]: { min: OWN } }, OWN, null).readOnly, false);
  assert.equal(evaluateUpgradeHint({ [COMPAT_KEY]: { min: OWN, upgrade: 'true' } }, OWN, null).readOnly, false);
  assert.equal(evaluateUpgradeHint({ [COMPAT_KEY]: { ...NEW_COMPAT, upgrade: 'true' } }, OWN, null).readOnly, false);
});
