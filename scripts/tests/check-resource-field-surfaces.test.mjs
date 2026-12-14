// 自测：check-resource-field-surfaces.mjs（可见 ↔ 可编辑一致性门）
// 判据必须能两条腿都走：造一个残留 ⇒ 红；把残留删掉 ⇒ 绿。两次读数都断言，
// 否则「门一直是绿的」和「门一直在响」都通不过这个测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResourceFieldAudit } from '../check-resource-field-surfaces.mjs';

const API = [
  'object Store:',
  '  given Encoder[BotRecord] = Encoder.instance { b =>',
  '    Json.obj(',
  '      "id" -> b.id.asJson,',
  '      "name" -> b.name.asJson,',
  '      "modelRef" -> b.modelRef.asJson',
  '    )',
  '  }',
  '',
  '  given Decoder[BotRecord] = Decoder.instance { c => c }',
  '',
].join('\n');

// 展示面：副标题 = 名称 + 「默认模型」尾段（今天的缺陷形态）+ 保存链一行。
function surfaceSource({ withRetiredProjection }) {
  const lines = [
    'function botRow(bot) {',
    '  const label = bot.name || bot.id || "Bot";',
    '  // 注释里提到 bot.modelRef 不算投影（stripComments 会剔掉这一行）',
  ];
  if (withRetiredProjection) {
    lines.push('  const raw = typeof bot.modelRef === "string" ? bot.modelRef.trim() : "";');
    lines.push('  return `${label} · ${raw}`;');
  } else {
    lines.push('  return label;');
  }
  lines.push('}');
  lines.push('');
  lines.push('function saveBotProfile() {');
  lines.push('  const payload = { name: "x" };');
  lines.push('  return payload;');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function fixture({ withRetiredProjection }) {
  const root = mkdtempSync(join(tmpdir(), 'rfs-'));
  mkdirSync(join(root, 'src/main/scala/x'), { recursive: true });
  mkdirSync(join(root, 'src/main/resources/web/js'), { recursive: true });
  writeFileSync(join(root, 'src/main/scala/x/Store.scala'), API);
  const surface = surfaceSource({ withRetiredProjection });
  for (const name of ['contacts.js', 'botMode.js']) writeFileSync(join(root, 'src/main/resources/web/js', name), surface);
  // 保存链位点按内容定位，不写死行号（夹具里加一行注释不该把「证据位点」判红）。
  const payloadLine = surface.split('\n').findIndex((l) => l.includes('payload = {')) + 1;
  const resources = [{
    name: 'bots',
    api: { file: 'src/main/scala/x/Store.scala', from: 'given Encoder[BotRecord]', to: 'given Decoder[BotRecord]' },
    surfaces: ['js/contacts.js', 'js/botMode.js'],
    fields: {
      id: { status: 'readonly', reason: '身份键' },
      name: { status: 'edit', payloadKey: 'name', payloadSite: `js/contacts.js:${payloadLine}`, control: '名称输入' },
      modelRef: { status: 'retired', since: '05898075c', reason: '默认模型格已撤除', allow: [] },
    },
  }];
  return { root, resources };
}

test('retired 字段仍被投影到展示面 ⇒ 红（今天的缺陷形态）', () => {
  const { root, resources } = fixture({ withRetiredProjection: true });
  try {
    const res = runResourceFieldAudit(root, resources);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /已退役字段仍在展示面被读：src\/main\/resources\/web\/js\/(contacts|botMode)\.js:\d+/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('同一份台账，投影删掉 ⇒ 绿（红转绿两次读数）', () => {
  const { root, resources } = fixture({ withRetiredProjection: false });
  try {
    const res = runResourceFieldAudit(root, resources);
    assert.deepEqual(res.errors, []);
    assert.equal(res.ok, true);
    assert.equal(res.fields, 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('API 新增字段没进台账 ⇒ 红', () => {
  const { root, resources } = fixture({ withRetiredProjection: false });
  try {
    writeFileSync(join(root, 'src/main/scala/x/Store.scala'),
      API.replace('"modelRef" -> b.modelRef.asJson', '"modelRef" -> b.modelRef.asJson,\n      "safetyMode" -> b.safetyMode.asJson'));
    const res = runResourceFieldAudit(root, resources);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /字段 "safetyMode" .*台账没登记/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('台账留着 API 已删的字段 ⇒ 红（台账不许变历史清单）', () => {
  const { root, resources } = fixture({ withRetiredProjection: false });
  try {
    writeFileSync(join(root, 'src/main/scala/x/Store.scala'),
      API.replace(',\n      "modelRef" -> b.modelRef.asJson', ''));
    const res = runResourceFieldAudit(root, resources);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /台账字段 "modelRef" 已不在/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('edit 字段的保存 payload 位点失效 ⇒ 红（改了不落盘）', () => {
  const { root, resources } = fixture({ withRetiredProjection: false });
  try {
    writeFileSync(join(root, 'src/main/resources/web/js/contacts.js'),
      surfaceSource({ withRetiredProjection: false }).replace('const payload = { name: "x" };', 'const payload = {};'));
    const res = runResourceFieldAudit(root, resources);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /保存 payload 位点失效/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readonly 在册但展示面零命中 ⇒ 红（该是 retired 或 shows:false）', () => {
  const { root, resources } = fixture({ withRetiredProjection: false });
  try {
    // id 改为只读在册，但展示面不再提它（模拟「字段已从渲染里消失、台账还写着只读」）
    const noId = surfaceSource({ withRetiredProjection: false }).replace('bot.name || bot.id', 'bot.name');
    for (const name of ['contacts.js', 'botMode.js']) writeFileSync(join(root, 'src/main/resources/web/js', name), noId);
    const res = runResourceFieldAudit(root, resources);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /只读在册但展示面零命中/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
