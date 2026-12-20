// group-mention-targets.test.mjs — 群 @ 候选合并纯函数（群资料单面板批 2026-12-20，FIX-1）单测。
//
// 被测 = js/messages/groupMentionTargets.js `mergeGroupMentionTargets`：
//   · 名册腿优先（服务端权威 owner/bot 对），缺名/缺 id 跳过；
//   · 本机 Bot 快照补位，与名册同 id 去重（名册形状胜出）；
//   · 归一形状 {kind:'bot', id, name, ownerUserId, raw, fromRoster}。
//
// 跑法：node --test tests/group-mention-targets.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeGroupMentionTargets } from '../src/main/resources/web/js/messages/groupMentionTargets.js';

const rosterBot = (botId, displayName, ownerUserId = 'u-1', extra = {}) => ({
  botId, displayName, ownerUserId, state: 'active', ...extra,
});
const localBot = (id, name, extra = {}) => ({ kind: 'bot', id, name, ...extra });

test('名册腿优先且归一：owner/raw/fromRoster 齐全、顺序保持', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('b1', '小红薯', 'u-kai', { intro: '答疑' }), rosterBot('b2', '设计搭子', 'u-mashiro')],
    [],
  );
  assert.deepEqual(out.map((x) => [x.id, x.name, x.ownerUserId, x.fromRoster]), [
    ['b1', '小红薯', 'u-kai', true],
    ['b2', '设计搭子', 'u-mashiro', true],
  ]);
  assert.equal(out[0].kind, 'bot');
  assert.equal(out[0].raw.intro, '答疑');
});

test('缺名/缺 id 的名册行跳过（无法 @ 的行不进候选）', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('b1', ''), rosterBot('', '无名'), null, rosterBot('b2', '设计搭子')],
    [],
  );
  assert.deepEqual(out.map((x) => x.id), ['b2']);
});

test('本机 Bot 补位：名册缺席的 id 才进候选（ownerUserId 留空，发送腿按 viewer 补）', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('b1', '小红薯', 'u-kai')],
    [localBot('b1', '小红薯'), localBot('b9', '速记助手', { avatarUrl: 'data:x' }), { kind: 'friend', id: 'f1', name: 'Kai' }],
  );
  assert.deepEqual(out.map((x) => x.id), ['b1', 'b9']);
  assert.equal(out[0].fromRoster, true);
  assert.equal(out[1].fromRoster, false);
  assert.equal(out[1].ownerUserId, '');
  assert.equal(out[1].avatarUrl, 'data:x');
});

test('同 id 双腿去重：只留名册形状（服务端权威 owner 不被空 owner 覆盖）', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('b1', '小红薯', 'u-kai')],
    [localBot('b1', '小红薯（本机别名）')],
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].fromRoster, true);
  assert.equal(out[0].name, '小红薯');
  assert.equal(out[0].ownerUserId, 'u-kai');
});

test('非法入参不抛：非数组/缺省腿按空集处理', () => {
  assert.deepEqual(mergeGroupMentionTargets(null, undefined), []);
  assert.deepEqual(mergeGroupMentionTargets('x', 42), []);
  assert.deepEqual(mergeGroupMentionTargets([], [localBot('b1', 'A')]).map((x) => x.id), ['b1']);
});

test('既有发送腿口径保持：非 bot kind 与缺 id 的快照项不进候选', () => {
  const out = mergeGroupMentionTargets([], [
    { kind: 'group', id: 'g1', name: '某群' },
    { kind: 'bot', name: '无 id' },
    { kind: 'bot', id: 'ok', name: '有效' },
  ]);
  assert.deepEqual(out.map((x) => x.id), ['ok']);
});
