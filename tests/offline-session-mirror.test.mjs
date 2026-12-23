// offline-session-mirror.test.mjs — 会话清单镜像纯函数单测（切片⑦ A-2，台账 #5959）。
// 被测模块零静态 import（node --test 直跑）；IDB 粘合腿（save/load）不在本面 ——
// 浏览器侧行为由 playwright 自足 spec（tests/mobile-offline-console.spec.mjs）盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MIRROR_SCHEMA,
  MIRROR_MAX_SESSIONS,
  normalizeSessionListSnapshot,
  isUsableMirrorSnapshot,
  shouldSeedOfflineList,
} from '../src/main/resources/web/js/offlineSessionMirror.js';

const sid = (i) => `sess-${String(i).padStart(3, '0')}`;
const frameWith = (n, extra = {}) => ({
  sessions: Array.from({ length: n }, (_, i) => ({ id: sid(i), name: `S${i}`, updatedAt: 1000 + i })),
  folders: [],
  foldersWithRules: [],
  activeId: sid(0),
  ...extra,
});

test('normalize: 合法帧 → schema 版本化快照，保服务端序、字段收口', () => {
  const snap = normalizeSessionListSnapshot(frameWith(3), 1234);
  assert.ok(snap);
  assert.equal(snap.schema, MIRROR_SCHEMA);
  assert.equal(snap.savedAt, 1234);
  assert.equal(snap.activeId, 'sess-000');
  assert.deepEqual(snap.sessions.map((s) => s.id), ['sess-000', 'sess-001', 'sess-002']);
  assert.deepEqual(snap.folders, []);
  assert.deepEqual(snap.foldersWithRules, []);
});

test('normalize: 剔除无 id 行；全不合法 ⇒ null（不落空镜）', () => {
  const dirty = { sessions: [{ name: 'no-id' }, { id: 'ok-1' }, null, 'str'] };
  const snap = normalizeSessionListSnapshot(dirty, 1);
  assert.ok(snap);
  assert.deepEqual(snap.sessions.map((s) => s.id), ['ok-1']);
  assert.equal(normalizeSessionListSnapshot({ sessions: [{ name: 'x' }] }, 1), null);
  assert.equal(normalizeSessionListSnapshot({ sessions: [] }, 1), null);
  assert.equal(normalizeSessionListSnapshot(null, 1), null);
  assert.equal(normalizeSessionListSnapshot('frame', 1), null);
});

test('normalize: 上限截尾（保前 MIRROR_MAX_SESSIONS 条，服务端序不动）', () => {
  const snap = normalizeSessionListSnapshot(frameWith(MIRROR_MAX_SESSIONS + 25), 7);
  assert.equal(snap.sessions.length, MIRROR_MAX_SESSIONS);
  assert.equal(snap.sessions[0].id, 'sess-000');
  assert.equal(snap.sessions[MIRROR_MAX_SESSIONS - 1].id, sid(MIRROR_MAX_SESSIONS - 1));
});

test('normalize: 异形 folders/foldersWithRules 收口为数组；activeId 非串归空', () => {
  const snap = normalizeSessionListSnapshot(
    frameWith(1, { folders: [{ id: 'f1' }, 'bad'], foldersWithRules: ['a', 3], activeId: 42 }),
    1
  );
  assert.deepEqual(snap.folders, [{ id: 'f1' }]);
  assert.deepEqual(snap.foldersWithRules, ['a']);
  assert.equal(snap.activeId, '');
});

test('usability: schema / 账号分区 / 空表 三闸', () => {
  const snap = { ...normalizeSessionListSnapshot(frameWith(1), 1), acct: '' };
  assert.ok(isUsableMirrorSnapshot(snap, ''));
  assert.ok(!isUsableMirrorSnapshot(snap, 'user-a'), '账号分区不串');
  assert.ok(!isUsableMirrorSnapshot({ ...snap, schema: 99 }, ''), 'schema 漂移拒收');
  assert.ok(!isUsableMirrorSnapshot({ ...snap, sessions: [] }, ''), '空清单不可用');
  assert.ok(!isUsableMirrorSnapshot(null, ''), '非对象拒收');
  const tagged = { ...normalizeSessionListSnapshot(frameWith(1), 1), acct: 'user-a' };
  assert.ok(isUsableMirrorSnapshot(tagged, 'user-a'));
});

test('seed 判定: 权威帧已到 ⇒ 永不 seed；无镜 ⇒ 不 seed；否则 seed', () => {
  const snap = normalizeSessionListSnapshot(frameWith(1), 1);
  assert.equal(shouldSeedOfflineList({ initialSessionListReceived: true, snapshot: snap }), false);
  assert.equal(shouldSeedOfflineList({ initialSessionListReceived: false, snapshot: null }), false);
  assert.equal(shouldSeedOfflineList({ initialSessionListReceived: false, snapshot: snap }), true);
  assert.equal(shouldSeedOfflineList({ snapshot: snap }), true, '缺省按未到判');
  assert.equal(shouldSeedOfflineList({}), false);
});
