// recording-api-core.test.mjs — 录音面板接口层纯逻辑闸（第二批节点 2a，2026-12-14）。
//
// 覆盖：错误归一（后端的 code / error 原样带出）、火山 45000030 分态、
// 引擎表单 → patch 体（API Key 留空 = 保留旧值 / 显式清除 / endpoint 留空 = 清除）、
// 协议表（留位协议不可选 + 云引擎标记）、能力默认表与实测覆盖、角色读数、
// 转写进度 WS 帧解析（无关帧一律 null）、时长/耗时读数。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RECORDING_PROTOCOLS,
  buildEnginePatch,
  capabilityRows,
  engineCapabilities,
  engineCredentialGap,
  engineRoleOf,
  engineRowStatus,
  engineUsable,
  errorView,
  formatDurationLabel,
  formatLatencyLabel,
  isCloudProtocol,
  isServiceNotGranted,
  mergeCapabilities,
  normalizeApiError,
  parseRecordingFrame,
  protocolMeta,
  recordingStatusKey,
  recordingStatusTone,
  roleLabelKey,
  validateEngineForm,
} from '../src/main/resources/web/js/recording/recordingApiCore.js';

test('normalizeApiError：后端 {ok:false, code, error} 原样带出', () => {
  const err = normalizeApiError(400, { ok: false, code: 'INVALID_ENGINE', error: 'name is required' });
  assert.deepEqual(err, { code: 'INVALID_ENGINE', message: 'name is required', status: 400 });
});

test('normalizeApiError：401/403 无信封 ⇒ AUTH_REQUIRED；网络失败 status=0 带兜底原因', () => {
  assert.equal(normalizeApiError(401, null).code, 'AUTH_REQUIRED');
  assert.equal(normalizeApiError(403, null).code, 'AUTH_REQUIRED');
  const net = normalizeApiError(0, null, 'Failed to fetch');
  assert.equal(net.status, 0);
  assert.equal(net.message, 'Failed to fetch');
  assert.equal(normalizeApiError(500, {}).code, 'REQUEST_FAILED');
});

test('isServiceNotGranted：火山 45000030 三种到达形态都认（码 / 服务端码 / 原文）', () => {
  assert.equal(isServiceNotGranted({ code: 'SERVICE_NOT_GRANTED' }), true);
  assert.equal(isServiceNotGranted({ message: 'volcano 45000030 requested resource not granted' }), true);
  assert.equal(isServiceNotGranted({ code: 'ENGINE_ERROR', message: 'requested resource not granted' }), true);
  assert.equal(isServiceNotGranted({ code: 'ENGINE_ERROR', message: 'invalid api key' }), false);
  assert.equal(isServiceNotGranted(null), false);
});

test('errorView：未开通服务不走「Key 错」，也不当通用错误', () => {
  const view = errorView({ code: 'ENGINE_ERROR', message: '45000030 requested resource not granted', status: 502 });
  assert.equal(view.titleKey, 'recording.err.notGrantedTitle');
  assert.equal(view.hintKey, 'recording.err.notGrantedHint');
  assert.equal(view.through, false);
  // 原文不被改写：界面要显示真实原因。
  assert.match(view.message, /45000030/);
});

test('errorView：连不上引擎 = 提示机器没开机/服务没起（可改用其它引擎）', () => {
  const view = errorView({ code: 'ENGINE_UNREACHABLE', message: 'connect timeout', status: 502 });
  assert.equal(view.titleKey, 'recording.err.unreachableTitle');
  assert.equal(view.hintKey, 'recording.err.unreachableHint');
});

test('errorView：未收录的码原样直出（through=true，不编假结论）', () => {
  const view = errorView({ code: 'SOMETHING_NEW', message: 'boom', status: 500 });
  assert.equal(view.through, true);
  assert.equal(view.titleKey, '');
  assert.equal(view.code, 'SOMETHING_NEW');
  assert.equal(view.message, 'boom');
});

test('协议表：内置两种可选，通义听悟/腾讯云留位不可选', () => {
  const byValue = new Map(RECORDING_PROTOCOLS.map((p) => [p.value, p]));
  assert.deepEqual([...byValue.keys()], ['openai', 'volcano', 'tianguo', 'tencent']);
  assert.equal(byValue.get('openai').disabled, false);
  assert.equal(byValue.get('volcano').disabled, false);
  assert.equal(byValue.get('tianguo').disabled, true);
  assert.equal(byValue.get('tencent').disabled, true);
  assert.equal(byValue.get('tencent').unavailableKey, 'recording.protocol.unavailable');
  // 云引擎明示面（录音会上传到厂商）
  assert.equal(isCloudProtocol('volcano'), true);
  assert.equal(isCloudProtocol('openai'), false);
  // 未知协议降级成 OpenAI 兼容，不抛
  assert.equal(protocolMeta('weird').value, 'openai');
});

test('engineCredentialGap：火山缺令牌 = 不可选；OpenAI 兼容可留空', () => {
  const volcanoGap = engineCredentialGap({ protocol: 'volcano', hasKey: false, hasToken: false });
  assert.ok(volcanoGap);
  assert.equal(volcanoGap.code, 'CREDENTIALS_MISSING');
  assert.equal(volcanoGap.hintKey, 'recording.engine.credentialMissingHint');
  assert.equal(engineUsable({ protocol: 'volcano', hasKey: false, hasToken: false }), false);
  assert.equal(engineUsable({ protocol: 'volcano', hasToken: true }), true);
  assert.equal(engineUsable({ protocol: 'volcano', hasKey: true }), true);
  assert.equal(engineUsable({ protocol: 'openai', hasKey: false, hasToken: false }), true);
});

test('buildEnginePatch：留空 Key = 不发该字段（保留旧值）；clearApiKey = 显式清除', () => {
  const keep = buildEnginePatch({ name: ' 自建 ', protocol: 'openai', endpoint: ' http://h:8000/v1 ', model: '', apiKey: '   ' });
  assert.equal(keep.name, '自建');
  assert.equal(keep.protocol, 'openai');
  assert.equal(keep.endpoint, 'http://h:8000/v1');
  assert.equal(keep.model, null, '留空的模型名 = 清除');
  assert.equal('apiKey' in keep, false, '留空的 Key 不发送');

  const set = buildEnginePatch({ name: 'x', protocol: 'volcano', endpoint: 'https://h/v1', apiKey: ' sk-1 ' });
  assert.equal(set.apiKey, 'sk-1');

  const clear = buildEnginePatch({ name: 'x', protocol: 'openai', endpoint: 'http://h/v1', clearApiKey: true });
  assert.equal(clear.apiKey, null);
});

test('buildEnginePatch：超范围 timeoutS 不发（后端自己也有 [30,21600] 闸）', () => {
  assert.equal('timeoutS' in buildEnginePatch({ name: 'x', protocol: 'openai', endpoint: 'http://h', timeoutS: 5 }), false);
  assert.equal(buildEnginePatch({ name: 'x', protocol: 'openai', endpoint: 'http://h', timeoutS: 600 }).timeoutS, 600);
});

test('validateEngineForm：名称/地址必填，地址必须带协议头', () => {
  assert.equal(validateEngineForm({ name: '', endpoint: 'http://h' }), 'recording.engine.errNameRequired');
  assert.equal(validateEngineForm({ name: 'a', endpoint: '' }), 'recording.engine.errEndpointRequired');
  assert.equal(validateEngineForm({ name: 'a', endpoint: 'h:8000' }), 'recording.engine.errEndpointScheme');
  assert.equal(validateEngineForm({ name: 'a', endpoint: 'https://h' }), null);
});

test('能力：协议默认表 + 实测覆盖（缺席的键保留默认）', () => {
  const openai = engineCapabilities({ protocol: 'openai' });
  assert.deepEqual(openai, { diarization: true, timestamps: true, terms: true, voiceprint: false });
  // Kai 实测给声纹 ⇒ 覆盖成 true
  const measured = mergeCapabilities(openai, { voiceprint: true, terms: false });
  assert.deepEqual(measured, { diarization: true, timestamps: true, terms: false, voiceprint: true });
  // 无实测 ⇒ 原样
  assert.deepEqual(mergeCapabilities(openai, null), openai);
  const rows = capabilityRows(measured);
  assert.deepEqual(rows.map((r) => r.on), [true, true, false, true]);
  assert.equal(rows[0].labelKey, 'recording.capability.diarization');
});

test('角色读数：id 槽位是权威（引擎自带的 role 只是响应体副产品）', () => {
  const cfg = { defaultEngineId: 'a', backupEngineId: 'b' };
  assert.equal(engineRoleOf(cfg, 'a'), 'default');
  assert.equal(engineRoleOf(cfg, 'b'), 'backup');
  assert.equal(engineRoleOf(cfg, 'c'), 'none');
  assert.equal(roleLabelKey('default'), 'recording.engine.roleDefault');
  assert.equal(roleLabelKey('backup'), 'recording.engine.roleBackup');
});

test('engineRowStatus：连通读数优先，其次凭据缺口，再次协议事实', () => {
  assert.deepEqual(engineRowStatus({ protocol: 'openai' }, { ok: true, latencyMs: 32.4 }),
    { key: 'recording.engine.testedOkMs', params: { ms: 32 }, tone: 'ok' });
  assert.equal(engineRowStatus({ protocol: 'openai' }, { ok: true, latencyMs: 0 }).key, 'recording.engine.testedOk');
  assert.equal(engineRowStatus({ protocol: 'openai' }, { ok: false }).key, 'recording.engine.testedFail');
  assert.equal(engineRowStatus({ protocol: 'volcano', hasToken: false }, null).key, 'recording.engine.credentialMissing');
  assert.equal(engineRowStatus({ protocol: 'volcano', hasToken: true }, null).key, 'recording.engine.configured');
  assert.equal(engineRowStatus({ protocol: 'openai' }, null).key, 'recording.engine.untested');
});

test('parseRecordingFrame：只认 recordingUpdated，脏帧一律 null', () => {
  const frame = parseRecordingFrame({ type: 'recordingUpdated', recording: { id: 'rec-1', status: 'running', progress: 42 } });
  assert.ok(frame);
  assert.equal(frame.id, 'rec-1');
  assert.equal(frame.status, 'running');
  assert.equal(frame.progress, 42);
  assert.equal(parseRecordingFrame({ type: 'configUpdated' }), null);
  assert.equal(parseRecordingFrame({ type: 'recordingUpdated', recording: {} }), null);
  assert.equal(parseRecordingFrame(null), null);
  assert.equal(parseRecordingFrame('x'), null);
});

test('状态读数：六态键 + 语义色', () => {
  assert.equal(recordingStatusKey('completed'), 'recording.status.completed');
  assert.equal(recordingStatusKey('weird'), 'recording.status.queued');
  assert.equal(recordingStatusTone('completed'), 'ok');
  assert.equal(recordingStatusTone('failed'), 'err');
  assert.equal(recordingStatusTone('running'), 'busy');
  assert.equal(recordingStatusTone('cancelled'), 'muted');
});

test('时长/耗时读数：未知不编造', () => {
  assert.equal(formatDurationLabel(1580), '26:20');
  assert.equal(formatDurationLabel(3725), '1:02:05');
  assert.equal(formatDurationLabel(0), '');
  assert.equal(formatDurationLabel(null), '');
  assert.equal(formatLatencyLabel(32), '32 ms');
  assert.equal(formatLatencyLabel(1234), '1.2 s');
  assert.equal(formatLatencyLabel(-1), '');
});
