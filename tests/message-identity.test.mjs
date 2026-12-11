// message-identity.test.mjs — `mid` 配方的双端一致性验收（聊天检索统一批1，
// 2026-12-12）。
//
// 本文件的向量与 `src/test/scala/nebflow/shared/ChatMessageIdentitySpec.scala`
// **逐字相同**：两侧跑同一组输入，断言的 mid 字面量也相同。任何一侧改口径
// （归一化、角色折叠、FNV 实现、ts 处理）都会让其中一侧红——这就是「逐字节互逆」
// 契约的可执行形态。
//
// Run: node --test tests/message-identity.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MID_MAX_LENGTH,
  MID_ROLES,
  carriesMid,
  fnv1a64Hex,
  isMid,
  messageFingerprint,
  messageMid,
  MID_CARRIER_TYPES,
  midOfCarrier,
  midOfMessage,
  normalizeForFingerprint,
  parseMid,
} from '../src/main/resources/web/js/messageIdentity.js';

test('mid 向量（与 ChatMessageIdentitySpec.scala 逐字相同）', () => {
  assert.equal(messageMid({ ts: 0, role: 'assistant', text: '' }), '0:assistant:cbf29ce484222325');
  assert.equal(messageMid({ ts: 1700000000000, role: 'user', text: 'Hello, World!' }), '1700000000000:user:10d9315e924a5581');
  assert.equal(messageMid({ ts: 1764500000000, role: 'assistant', text: '**粗体**\n- 列表 `code`' }), '1764500000000:assistant:be049c6d75ba3d19');
  assert.equal(messageMid({
    ts: 1764500001000,
    role: 'assistant',
    text: '多行正文第一行 anchor-multiline-needle\n第二行：换行会把索引 snippet 压平\n第三行：结束',
  }), '1764500001000:assistant:1948410454c0f2e4');
  assert.equal(messageMid({ ts: 1764500003000, role: 'user', text: '收到🙂 OK 👍' }), '1764500003000:user:b34692c60a7128dc');
  // 角色折叠：ai/agent 等同 assistant（索引里可能残留旧词汇）。
  assert.equal(messageMid({ ts: 1764500004000, role: 'ai', text: 'folded role' }), '1764500004000:assistant:516e430e0db8f37f');
});

test('空白/markdown 改写不改变身份（批0 的实测根因）', () => {
  const a = messageMid({ ts: 1764500002000, role: 'assistant', text: 'a b\nc  d' });
  const b = messageMid({ ts: 1764500002000, role: 'assistant', text: 'a  b    c\nd' });
  assert.equal(a, '1764500002000:assistant:fc179f83ee0724dd');
  assert.equal(a, b);
});

test('归一化只留字母与十进制数字', () => {
  assert.equal(normalizeForFingerprint('**粗体** `code` 42'), '粗体code42');
  assert.equal(normalizeForFingerprint('A b-c_D'), 'abcd');
  assert.equal(normalizeForFingerprint('🙂👍'), '');
  assert.equal(fnv1a64Hex(''), 'cbf29ce484222325');
  assert.equal(messageFingerprint('Hello, World!'), '10d9315e924a5581');
});

test('旧行无戳 ⇒ ts 归零；负戳同样归零', () => {
  assert.equal(messageMid({ ts: 0, role: 'user', text: 'x' }), messageMid({ ts: -5, role: 'user', text: 'x' }));
  assert.ok(messageMid({ ts: -1, role: 'user', text: 'x' }).startsWith('0:user:'));
  assert.equal(messageMid({}), '0:assistant:cbf29ce484222325');
});

test('parseMid/isMid：形状合法才认，非法一律 null', () => {
  assert.deepEqual(parseMid('1764500001000:assistant:1948410454c0f2e4'), {
    ts: 1764500001000, role: 'assistant', fingerprint: '1948410454c0f2e4',
  });
  assert.ok(isMid(messageMid({ ts: 7, role: 'user', text: 'hi' })));
  assert.equal(isMid(''), false);
  assert.equal(isMid('abc'), false);
  assert.equal(isMid('7:user'), false, '缺指纹段');
  assert.equal(isMid('7:ai:deadbeef'), false, '旧角色词汇不在 MID_ROLES 内');
  assert.equal(isMid('x:user:deadbeef'), false, 'ts 非数字');
  assert.equal(isMid('-1:user:deadbeef'), false, '负 ts');
  assert.equal(isMid('1:user:' + 'f'.repeat(MID_MAX_LENGTH)), false, '超长');
  assert.deepEqual(MID_ROLES, ['user', 'assistant']);
});

test('承载面：只有 user/ai/agent 三类消息行打 mid', () => {
  assert.deepEqual(MID_CARRIER_TYPES, ['user', 'ai', 'agent']);
  assert.equal(carriesMid({ type: 'user' }), true);
  assert.equal(carriesMid({ type: 'ai' }), true);
  assert.equal(carriesMid({ type: 'agent' }), true);
  assert.equal(carriesMid({ type: 'tool' }), false);
  assert.equal(carriesMid({ type: 'ask' }), false);
  assert.equal(midOfCarrier({ type: 'tool', text: 'x', timestamp: 1 }), null);
  // 取值面纪律：只读 `text` 单字段（不含 thinking/attachments），否则两侧指纹不等。
  assert.equal(
    midOfMessage({ type: 'ai', text: '正文', thinking: '内心戏', timestamp: 14 }),
    messageMid({ ts: 14, role: 'assistant', text: '正文' })
  );
  assert.equal(midOfCarrier({ type: 'user', text: 'hi', timestamp: 15 }), messageMid({ ts: 15, role: 'user', text: 'hi' }));
});
