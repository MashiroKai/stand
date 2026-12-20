// tests/recording-panel-core.test.mjs — 录音面板批 2b 纯逻辑单测。
//
// 覆盖判据（全部来自批 1 后端的真实投影形状）：
//   · 列表状态面：进行中/完成/失败/取消 的语气与进度、ETA、备用引擎标记
//   · 时钟面：分:秒 / 时分:秒
//   · 文稿分块：相邻同说话人合段、时间戳取块首、改名映射优先于原标签
//   · 纯文本全文：带说话人与时间戳（转发腿的正文）
//   · 声纹：行读数、登记候选（只认 completed 且有声纹向量的录音）、说话人标签去重
//   · 转发源：缺正文/缺 id ⇒ null；正常形状满足统一转发弹窗的必填面
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatClock, formatBytes, recordStatusView, recordMetaParts, speakerDisplayName,
  transcriptBlocks, transcriptPlainText, voiceprintRowView, voiceprintCandidates,
  speakerLabelsOf, forwardSourceOf, progressView, engineShortName, summaryView,
} from '../src/main/resources/web/js/recording/recordingPanelCore.js';

test('formatClock：分:秒 与 时:分:秒 两档', () => {
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(9), '00:09');
  assert.equal(formatClock(147), '02:27');
  assert.equal(formatClock(3600), '1:00:00');
  assert.equal(formatClock(3725), '1:02:05');
  assert.equal(formatClock(-5), '00:00');
  assert.equal(formatClock('nope'), '00:00');
});

test('formatBytes：KB / MB 两档，0 与脏值 ⇒ 空串', () => {
  assert.equal(formatBytes(0), '');
  assert.equal(formatBytes(null), '');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(4715564), '4.5 MB');
});

test('recordStatusView：进行中带进度与 ETA，完成无进度，失败带错误码原文', () => {
  const running = recordStatusView({ status: 'running', progress: 42.6, etaS: 80 });
  assert.equal(running.statusKey, 'recording.status.running');
  assert.equal(running.tone, 'busy');
  assert.equal(running.running, true);
  assert.equal(running.progressPct, 43);
  assert.equal(running.etaS, 80);

  const done = recordStatusView({ status: 'completed', speakerCount: 2 });
  assert.equal(done.statusKey, 'recording.status.completed');
  assert.equal(done.running, false);
  assert.equal(done.progressPct, 0);

  const failed = recordStatusView({
    status: 'failed',
    usedBackupEngine: true,
    error: { code: 'SERVICE_NOT_GRANTED', message: '45000030 not granted' },
  });
  assert.equal(failed.tone, 'err');
  assert.equal(failed.errorCode, 'SERVICE_NOT_GRANTED');
  assert.equal(failed.errorMessage, '45000030 not granted');
  assert.equal(failed.usedBackup, true);

  // 未知状态 ⇒ 兜底成 queued（不吐空文案）
  assert.equal(recordStatusView({ status: 'weird' }).statusKey, 'recording.status.queued');
  // 进度脏值不越界
  assert.equal(recordStatusView({ status: 'running', progress: 999 }).progressPct, 100);
  assert.equal(recordStatusView({ status: 'running', progress: -3 }).progressPct, 0);
});

test('progressView：进行中给百分比与 ETA 时钟，静态给 0/空', () => {
  assert.deepEqual(progressView({ status: 'running', progress: 45, etaS: 95 }), {
    running: true, pct: 45, etaS: 95, etaLabel: '01:35',
  });
  assert.deepEqual(progressView({ status: 'completed' }), {
    running: false, pct: 0, etaS: null, etaLabel: '',
  });
});

test('recordMetaParts：缺席项归零，段数取 summary.segmentCount', () => {
  const m = recordMetaParts({
    durationS: 147.4, speakerCount: 2, segmentCount: 3, segments: [{}, {}, {}, {}, {}],
    engineName: 'Kai', sizeBytes: 4715564,
  });
  assert.equal(m.durationS, 147.4);
  assert.equal(m.speakerCount, 2);
  assert.equal(m.segmentCount, 3); // summary 发哪项就读哪项（不再从 segments 猜）
  assert.equal(m.engineName, 'Kai');
  assert.equal(m.sizeBytes, 4715564);
  const empty = recordMetaParts({});
  assert.equal(empty.durationS, 0);
  assert.equal(empty.segmentCount, 0);
});

test('speakerDisplayName：改名映射 > 自动认人 > 原标签', () => {
  const detail = { speakerNames: { S01: '张三' }, autoNamedBy: { S02: '李四', S01: '错的值' } };
  assert.equal(speakerDisplayName(detail, 'S01'), '张三');
  assert.equal(speakerDisplayName(detail, 'S02'), '李四');
  assert.equal(speakerDisplayName(detail, 'S03'), 'S03');
  assert.equal(speakerDisplayName(detail, ''), '');
  assert.equal(speakerDisplayName(null, 'S09'), 'S09');
  // autoNamedBy 给的是声纹 id ⇒ 用声纹名渲染（2b 联调实际形状）
  const auto = { speakerNames: {}, autoNamedBy: { S01: 'vp-d8a1913b' }, segments: [] };
  assert.equal(speakerDisplayName(auto, 'S01', { 'vp-d8a1913b': '张三' }), '张三');
  assert.equal(speakerDisplayName(auto, 'S01'), 'vp-d8a1913b'); // 没有声纹表时退回 id（不吞）
});

test('transcriptBlocks：相邻同说话人合段、时间戳取块首、空段跳过', () => {
  const detail = {
    speakerNames: { S01: '张三' },
    segments: [
      { start: 0, end: 3, speaker: 'S01', text: '这次中子激发的伽马能谱测的怎么样？' },
      { start: 3, end: 8, speaker: 'S01', text: '数据我先过了一遍。' },
      { start: 8, end: 12, speaker: 'S02', text: '好。' },
      { start: 12, end: 13, speaker: 'S02', text: '   ' },
      { start: 65, end: 70, speaker: 'S01', text: '结论我整理一下。' },
    ],
  };
  const blocks = transcriptBlocks(detail);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].speaker, 'S01');
  assert.equal(blocks[0].name, '张三');
  assert.equal(blocks[0].at, '00:00');
  assert.equal(blocks[0].text, '这次中子激发的伽马能谱测的怎么样？ 数据我先过了一遍。');
  assert.equal(blocks[1].name, 'S02');
  assert.equal(blocks[1].at, '00:08');
  assert.equal(blocks[2].at, '01:05');
  // 合并块保留逐句起点（点句跳播落在那句，而不是整块开头）
  assert.deepEqual(blocks[0].segments, [
    { startS: 0, at: '00:00', text: '这次中子激发的伽马能谱测的怎么样？' },
    { startS: 3, at: '00:03', text: '数据我先过了一遍。' },
  ]);
  assert.deepEqual(blocks[2].segments, [{ startS: 65, at: '01:05', text: '结论我整理一下。' }]);
  assert.deepEqual(transcriptBlocks(null), []);
});

test('transcriptPlainText：带说话人与时间戳的全文（转发正文）', () => {
  const text = transcriptPlainText({
    speakerNames: { S01: '张三' },
    segments: [
      { start: 0, speaker: 'S01', text: '甲' },
      { start: 9, speaker: 'S02', text: '乙' },
    ],
  });
  assert.equal(text, '张三（00:00）甲\n\nS02（00:09）乙');
});

test('voiceprintRowView：只出人话读数（不带模型/维度等技术参数），脏值归零', () => {
  const v = voiceprintRowView({
    id: 'vp-1', name: '张三', embeddingModel: 'campplus-54158b13', dims: 192,
    speechS: 42.2, sourceRecordingTitle: '术语讨论', registeredAtMs: 1765000000000,
  });
  assert.deepEqual(v, {
    id: 'vp-1', name: '张三',
    speechS: 42.2, sourceTitle: '术语讨论', registeredAtMs: 1765000000000,
  });
  assert.equal('model' in v, false);
  assert.equal('dims' in v, false);
  const empty = voiceprintRowView(null);
  assert.equal(empty.id, '');
  assert.equal(empty.speechS, 0);
});

test('speakerLabelsOf：详情腿取 profiles，列表腿退回 segments，去重保序', () => {
  assert.deepEqual(
    speakerLabelsOf({ speakerProfiles: [{ speaker: 'S01' }, { speaker: 'S02' }] }),
    ['S01', 'S02'],
  );
  assert.deepEqual(
    speakerLabelsOf({ segments: [{ speaker: 'S02' }, { speaker: 'S01' }, { speaker: 'S02' }, {}] }),
    ['S02', 'S01'],
  );
  assert.deepEqual(speakerLabelsOf({}), []);
});

test('voiceprintCandidates：只认 completed + 有说话人；登记窗候选面', () => {
  const list = [
    { id: 'a', title: '甲', status: 'completed', speakerProfiles: [{ speaker: 'S01' }] },
    { id: 'b', title: '乙', status: 'running', segments: [{ speaker: 'S01' }] },
    { id: 'c', title: '丙', status: 'completed', segments: [] },
    { id: 'd', title: '丁', status: 'completed', segments: [{ speaker: 'S09' }] },
  ];
  const out = voiceprintCandidates(list);
  assert.deepEqual(out.map((c) => c.id), ['a', 'd']);
  assert.deepEqual(out[0].speakers, ['S01']);
  assert.deepEqual(out[1].speakers, ['S09']);
  assert.deepEqual(voiceprintCandidates(null), []);
});

test('forwardSourceOf：满足统一转发弹窗的必填面（sessionId + messageId），空正文 ⇒ null', () => {
  const src = forwardSourceOf(
    { id: 'rec-1', title: '术语讨论（联调）', createdAtMs: 1765000000123 },
    '张三（00:00）正文',
  );
  assert.equal(src.sessionId, 'recordings');
  assert.equal(src.messageId, 'recording:rec-1');
  assert.equal(src.senderName, '术语讨论（联调）');
  assert.equal(src.conversationName, '术语讨论（联调）');
  assert.equal(src.direction, 'in');
  assert.equal(src.createdAtMs, 1765000000123);
  assert.deepEqual(src.attachments, []);
  assert.equal(src.kind, '');
  // 空正文 / 缺 id ⇒ 不构造（转发员不接受空正文）
  assert.equal(forwardSourceOf({ id: 'rec-1' }, '   '), null);
  assert.equal(forwardSourceOf({ id: '' }, '正文'), null);
  assert.equal(forwardSourceOf({ id: 'rec-1', title: 't' }, null), null);
});

test('engineShortName：窄栏短名只去末尾括注（不截词、宽处不受影响）', () => {
  assert.equal(engineShortName('自建转写服务（某 MOSS 引擎）'), '自建转写服务');
  assert.equal(engineShortName('自建转写服务(某 MOSS 引擎)'), '自建转写服务');
  assert.equal(engineShortName('某 MOSS 引擎'), '某 MOSS 引擎');
  assert.equal(engineShortName('火山引擎'), '火山引擎');
  assert.equal(engineShortName(''), '');
  assert.equal(engineShortName('（只有括注）'), '（只有括注）'); // 去完变空 ⇒ 不吞全名
});

test('summaryView：有成稿才可切整理稿；无成稿/空白成稿强制回原文（负控）', () => {
  const none = summaryView({ segments: [] }, 'summary');
  assert.deepEqual(none, { hasSummary: false, active: 'original', markdown: '', atMs: 0, model: '' });
  const blank = summaryView({ summaryMarkdown: '   \n  ', summaryStatus: 'ready' }, 'summary');
  assert.equal(blank.hasSummary, false);
  assert.equal(blank.active, 'original');
  assert.equal(blank.markdown, '');
  const rec = {
    summaryMarkdown: '  # 纪要\n\n- 结论  ', summaryStatus: 'ready',
    summaryAtMs: 1797295770671, summaryModel: 'small-model',
  };
  const view = summaryView(rec, 'summary');
  assert.equal(view.hasSummary, true);
  assert.equal(view.active, 'summary');
  assert.equal(view.markdown, '# 纪要\n\n- 结论');
  assert.equal(view.atMs, 1797295770671);
  assert.equal(view.model, 'small-model');
  // 用户选「原文」时即便有成稿也停留在原文
  assert.equal(summaryView(rec, 'original').active, 'original');
  // 脏值容错
  const dirty = summaryView({ summaryMarkdown: 123, summaryAtMs: 'bad', summaryModel: null }, 'summary');
  assert.equal(dirty.hasSummary, false);
  assert.equal(dirty.active, 'original');
  assert.equal(dirty.atMs, 0);
  assert.equal(dirty.model, '');
  assert.equal(summaryView(null, 'summary').active, 'original');
});
