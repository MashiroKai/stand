// 斜杠插件加载（slash-plugin-load 批 2026-12-21）——候选过滤纯函数面判据。
// 作者令：「`/` 给 bot 加载 bot 型插件，temp 加载非 bot 型插件（除去 canvas 型插件）」。
// 被测面 = src/main/resources/web/js/input/slashPluginFilter.js（零依赖纯函数）。
// EXIT 0 = 绿。运行：node --test tests/slash-plugin-load.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isCanvasKind,
  pluginEligibleForSession,
  filterPluginCandidates,
  interpretMountReceipt,
} from '../src/main/resources/web/js/input/slashPluginFilter.js';

const botPack = { name: 'email-bot-pack', description: 'Bot email skills', version: '1.0.0', type: 'bot', kind: ['agent'], mounted: false };
const anotherBotPack = { name: 'crm-bot-pack', description: 'Bot CRM helpers', version: '2.1.0', type: 'bot', kind: ['agent'], mounted: true };
const plainPack = { name: 'visual-report', description: '可视化报告工具', version: '2.0.3', type: 'project', kind: ['agent'], mounted: false };
const canvasPack = { name: 'vcd-viewer', description: 'VCD waveform viewer', version: '1.0.0', type: 'project', kind: ['canvas'], mounted: false };
const botCanvasPack = { name: 'hybrid-pack', description: 'bot+canvas hybrid', version: '1.0.0', type: 'bot', kind: ['agent', 'canvas'], mounted: false };

test('isCanvasKind: kind 数组含 canvas ⇒ true；其余形态 ⇒ false', () => {
  assert.equal(isCanvasKind(['canvas']), true);
  assert.equal(isCanvasKind(['agent', 'canvas']), true);
  assert.equal(isCanvasKind(['agent']), false);
  assert.equal(isCanvasKind([]), false);
  assert.equal(isCanvasKind(undefined), false);
  assert.equal(isCanvasKind('canvas'), false, 'kind 必须是数组（字符串形态不认）');
});

test('pluginEligibleForSession: bot 会话只列 bot 型；temp/标准会话列非 bot 型；canvas 型两种会话都不列', () => {
  // bot 会话（sessionKind='bot'）
  assert.equal(pluginEligibleForSession(botPack, 'bot'), true, 'bot 会话 ⇒ bot 型插件有资格');
  assert.equal(pluginEligibleForSession(anotherBotPack, 'bot'), true);
  assert.equal(pluginEligibleForSession(plainPack, 'bot'), false, 'bot 会话 ⇒ 非 bot 型（project）不列');
  assert.equal(pluginEligibleForSession(canvasPack, 'bot'), false, 'bot 会话 ⇒ canvas 型不列');
  assert.equal(pluginEligibleForSession(botCanvasPack, 'bot'), false, 'bot+canvas 混合型按 canvas 排除');
  // temp 会话（sessionKind='temp'）
  assert.equal(pluginEligibleForSession(plainPack, 'temp'), true, 'temp 会话 ⇒ 非 bot 型插件有资格');
  assert.equal(pluginEligibleForSession(botPack, 'temp'), false, 'temp 会话 ⇒ bot 型不列');
  assert.equal(pluginEligibleForSession(canvasPack, 'temp'), false, 'temp 会话 ⇒ canvas 型不列');
  // 标准会话（'' / undefined）—— 与 temp 同面（非 bot 且非 canvas）
  assert.equal(pluginEligibleForSession(plainPack, ''), true);
  assert.equal(pluginEligibleForSession(botPack, ''), false);
  assert.equal(pluginEligibleForSession(canvasPack, ''), false, 'canvas 型在标准会话也不出现');
  // 畸形条目一律 false
  assert.equal(pluginEligibleForSession(null, 'bot'), false);
  assert.equal(pluginEligibleForSession({}, 'bot'), false);
  assert.equal(pluginEligibleForSession({ name: '', type: 'bot' }, 'bot'), false);
});

test('filterPluginCandidates: 查询按 name/description 子串匹配 + 按名排序 + mounted 原样透出', () => {
  const entries = [anotherBotPack, botPack, canvasPack, plainPack];
  // bot 会话全量（无查询）
  const botAll = filterPluginCandidates(entries, 'bot', '');
  assert.deepEqual(botAll.map((i) => i.name), ['crm-bot-pack', 'email-bot-pack'], 'bot 会话只列 bot 型且按名排序');
  assert.equal(botAll[0].mounted, true, 'mounted 标记透出（已加载徽标）');
  assert.equal(botAll[0].isPlugin, true, 'isPlugin 标记（下拉插件行走挂载执行）');
  assert.equal(botAll[0].desc, 'Bot CRM helpers');
  assert.equal(botAll[0].version, '2.1.0');
  // temp 会话全量
  const tempAll = filterPluginCandidates(entries, 'temp', '');
  assert.deepEqual(tempAll.map((i) => i.name), ['visual-report'], 'temp 会话只列非 bot 非 canvas');
  // 查询命中 name
  assert.deepEqual(filterPluginCandidates(entries, 'bot', 'crm').map((i) => i.name), ['crm-bot-pack']);
  // 查询命中 description（大小写不敏感）
  assert.deepEqual(filterPluginCandidates(entries, 'bot', 'EMAIL').map((i) => i.name), ['email-bot-pack']);
  // 查询命中中文 description
  assert.deepEqual(filterPluginCandidates(entries, 'temp', '可视化').map((i) => i.name), ['visual-report']);
  // 查询无命中 ⇒ 空数组（下拉层据此关浮层）
  assert.deepEqual(filterPluginCandidates(entries, 'bot', 'zzz'), []);
  // 非数组输入防御
  assert.deepEqual(filterPluginCandidates(null, 'bot', ''), []);
  assert.deepEqual(filterPluginCandidates(undefined, 'temp', ''), []);
});

test('interpretMountReceipt: mounted ⇒ success；already-* ⇒ already（scope 如实）；错误原文透传', () => {
  // 成功（bot 腿）
  assert.deepEqual(interpretMountReceipt({ status: 'mounted', scope: 'bot', plugin: 'p', detail: 'x' }, true, 200), {
    kind: 'success',
    scope: 'bot',
    plugin: 'p',
    detail: 'x',
  });
  // 成功（会话腿）
  assert.equal(interpretMountReceipt({ status: 'mounted', scope: 'session', plugin: 'p' }, true, 200).scope, 'session');
  // 幂等命中（bot 已带 / 会话已挂）⇒ already
  assert.equal(interpretMountReceipt({ status: 'already-loaded', scope: 'bot' }, true, 200).kind, 'already');
  assert.equal(interpretMountReceipt({ status: 'already-mounted', scope: 'session' }, true, 200).kind, 'already');
  // 引擎错误回执 ⇒ error + 原文（可读原因：类型不符 / 不存在 / 已封禁等）
  const errBody = { error: "Plugin 'x' has type 'project'; only 'bot' type plugins can be assigned to a Bot" };
  assert.deepEqual(interpretMountReceipt(errBody, false, 400).kind, 'error');
  assert.equal(interpretMountReceipt(errBody, false, 400).detail, errBody.error);
  // 非 JSON 错误体 ⇒ HTTP 状态码兜底
  assert.equal(interpretMountReceipt(null, false, 503).detail, 'HTTP 503');
  // 200 但形态不可读 ⇒ unexpected
  assert.equal(interpretMountReceipt({ odd: 1 }, true, 200).kind, 'error');
  assert.equal(interpretMountReceipt({ odd: 1 }, true, 200).detail, 'unexpected mount response');
});
