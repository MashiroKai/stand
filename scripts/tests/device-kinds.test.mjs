// device-kinds.test.mjs — 设备 kind 归一与分组（js/deviceKinds.js）单测（段 1 ④）。
// 契约：kind 取值 engine / desktop-client / mobile-client；缺省/未知 ⇒ engine（旧数据兼容）。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEVICE_KIND,
  normalizeDeviceKind,
  isClientKind,
  groupDevices,
} from '../../src/main/resources/web/js/deviceKinds.js';

test('kind literals match the cross-lane contract (不要改名)', () => {
  assert.equal(DEVICE_KIND.ENGINE, 'engine');
  assert.equal(DEVICE_KIND.DESKTOP, 'desktop-client');
  assert.equal(DEVICE_KIND.MOBILE, 'mobile-client');
});

test('missing / unknown kind falls back to engine (旧数据兼容)', () => {
  for (const raw of [undefined, null, '', '  ', 'engine', 'ENGINE', 'bot', 'unknown-kind', 42, {}]) {
    assert.equal(normalizeDeviceKind(raw), 'engine', `raw=${JSON.stringify(raw)}`);
    assert.equal(isClientKind(raw), false);
  }
});

test('desktop-client / mobile-client are recognized (trim + lowercase)', () => {
  assert.equal(normalizeDeviceKind('desktop-client'), 'desktop-client');
  assert.equal(normalizeDeviceKind('  Desktop-Client '), 'desktop-client');
  assert.equal(normalizeDeviceKind('mobile-client'), 'mobile-client');
  assert.equal(normalizeDeviceKind('MOBILE-CLIENT'), 'mobile-client');
  assert.equal(isClientKind('desktop-client'), true);
  assert.equal(isClientKind('mobile-client'), true);
});

test('groupDevices splits three kinds and preserves input order', () => {
  const devices = [
    { id: 'a', kind: 'engine' },
    { id: 'b', kind: 'desktop-client' },
    { id: 'c' },
    { id: 'd', kind: 'mobile-client' },
    { id: 'e', kind: 'weird' },
    { id: 'f', kind: 'mobile-client' },
  ];
  const grouped = groupDevices(devices);
  assert.deepEqual(grouped.engine.map((d) => d.id), ['a', 'c', 'e']);
  assert.deepEqual(grouped['desktop-client'].map((d) => d.id), ['b']);
  assert.deepEqual(grouped['mobile-client'].map((d) => d.id), ['d', 'f']);
  assert.ok(grouped.engine.every((d) => d.kind === 'engine'), 'missing kind is normalized to engine');
  assert.ok(grouped['mobile-client'].every((d) => d.kind === 'mobile-client'));
});

test('groupDevices tolerates non-array / bad entries', () => {
  assert.deepEqual(groupDevices(null), { engine: [], 'desktop-client': [], 'mobile-client': [] });
  assert.deepEqual(groupDevices([null, 3, { id: 'x' }]).engine.map((d) => d.id), ['x']);
});
