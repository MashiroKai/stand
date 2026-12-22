// group-mention-targets.test.mjs — 群 @ 候选合并纯函数单测。
//
// 被测 = js/messages/groupMentionTargets.js `mergeGroupMentionTargets`：
//   · 名册腿优先（服务端权威 owner/bot 对），缺名/缺 id 跳过；
//   · 成员腿（#5883 作者令 2026-12-22「也要能@群友」）：群成员进候选（kind 'friend'，
//     id = userId），缺 userId/缺名跳过；
//   · 🔴 零全局兜底：全局 Bot 快照腿已整腿删除（作者实拍：小红书/Auto/Bob/Lean 等
//     非本群 Bot 混进群 @ 弹层 = 修前该兜底腿所致），传什么都进不来；
//   · 归一形状 {kind, id, name, ...}，按 kind+id 去重（名册形状胜出）。
//
// 跑法：node --test tests/group-mention-targets.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeGroupMentionTargets } from '../src/main/resources/web/js/messages/groupMentionTargets.js';

const rosterBot = (botId, displayName, ownerUserId = 'u-1', extra = {}) => ({
  botId, displayName, ownerUserId, state: 'active', ...extra,
});
const member = (userId, name, avatarUrl, extra = {}) => ({ userId, name, avatarUrl, ...extra });

test('名册腿优先且归一：owner/raw/fromRoster 齐全、顺序保持', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('b1', '小红薯', 'u-kai', { intro: '答疑' }), rosterBot('b2', '设计搭子', 'u-mashiro')],
    [],
  );
  assert.deepEqual(out.map((x) => [x.kind, x.id, x.name, x.ownerUserId, x.fromRoster]), [
    ['bot', 'b1', '小红薯', 'u-kai', true],
    ['bot', 'b2', '设计搭子', 'u-mashiro', true],
  ]);
  assert.equal(out[0].raw.intro, '答疑');
});

test('缺名/缺 id 的名册行跳过（无法 @ 的行不进候选）', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('b1', ''), rosterBot('', '无名'), null, rosterBot('b2', '设计搭子')],
    [],
  );
  assert.deepEqual(out.map((x) => x.id), ['b2']);
});

test('成员腿：群成员进候选（kind friend，id = userId，avatarUrl 透传）', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('b1', '小红薯', 'u-kai')],
    [member('u-mashiro', 'Mashiro', 'https://a/x.png'), member('u-kai', 'Kai')],
  );
  assert.deepEqual(out.map((x) => [x.kind, x.id, x.name, x.fromRoster]), [
    ['bot', 'b1', '小红薯', true],
    ['friend', 'u-mashiro', 'Mashiro', false],
    ['friend', 'u-kai', 'Kai', false],
  ]);
  assert.equal(out[1].avatarUrl, 'https://a/x.png');
  assert.equal(out[2].avatarUrl, undefined);
});

test('成员缺 userId/缺名跳过；同名成员按 userId 去重', () => {
  const out = mergeGroupMentionTargets(
    [],
    [member('', '无id'), member('u1', ''), null, member('u2', '阿明'), member('u2', '阿明')],
  );
  assert.deepEqual(out.map((x) => x.id), ['u2']);
});

test('🔴 零全局兜底：全局 Bot 快照行（旧第二腿）传进来也必须进不了候选', () => {
  // 修前形态：mergeGroupMentionTargets(roster, getMentionTargetsSnapshot()) 把全局
  // Bot（小红书/Auto/Bob/Lean…）当第二兜底腿 —— 作者点名的越界候选。新函数第二参
  // 只认群成员 cells（{userId,name}），kind 'bot' 的全局快照行不再有通道。
  const globalBotSnapshotRows = [
    { kind: 'bot', id: 'bot-xhs', name: '小红书' },
    { kind: 'bot', id: 'bot-auto', name: 'Auto' },
  ];
  const out = mergeGroupMentionTargets([], globalBotSnapshotRows);
  assert.deepEqual(out, []);
});

test('空/非法入参 ⇒ 空候选（不抛）', () => {
  assert.deepEqual(mergeGroupMentionTargets(null, undefined), []);
  assert.deepEqual(mergeGroupMentionTargets('x', 42), []);
  assert.deepEqual(mergeGroupMentionTargets([], []).map((x) => x.id), []);
});

test('Bot 与成员互不挤位：同 id 双 kind 共存（名字空间独立）', () => {
  const out = mergeGroupMentionTargets(
    [rosterBot('u9', '同名')],
    [member('u9', '同名')],
  );
  assert.deepEqual(out.map((x) => [x.kind, x.id]), [['bot', 'u9'], ['friend', 'u9']]);
});
