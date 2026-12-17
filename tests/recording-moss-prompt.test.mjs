// tests/recording-moss-prompt.test.mjs — 本地 MOSS 部署提示词与 i18n 双语言键单测。
//
// 判据：
//   · 中 / 英提示词非空且不同；按 locale 选择（zh 开头 ⇒ 中文，其它 ⇒ 英文）。
//   · 提示词包含 Stand 真实支持的契约关键项：示例端点、response_format=verbose_json、
//     multipart 字段（file / model / hotwords / Authorization）、返回体 segments[].speaker
//     与 speaker_profiles、健康检查 /health 与 voiceprint_model / max_duration_s、
//     错误码口径（413 / 401 / 403 / truncated）、Stand 手动接入步骤与「不自动安装」的限制。
//   · i18n 新增键 zh-CN / en 双份齐全且非空。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  localMossDeployPrompt,
  MOSS_DEPLOY_PROMPT_ZH,
  MOSS_DEPLOY_PROMPT_EN,
} from '../src/main/resources/web/js/recording/recordingMossPrompt.js';
import zhCN from '../src/main/resources/web/js/locales/zh-CN.js';
import en from '../src/main/resources/web/js/locales/en.js';

const CRITICAL_TOKENS = [
  'http://127.0.0.1:8000/v1/audio/transcriptions',
  'MOSS-Transcribe-Diarize',
  'response_format',
  'verbose_json',
  'file',
  'model',
  'hotwords',
  'Authorization: Bearer',
  'segments',
  'speaker',
  'speaker_profiles',
  'embedding_model',
  '/health',
  'voiceprint_model',
  'max_duration_s',
  '413',
  '401',
  '403',
  'truncated',
];

test('localMossDeployPrompt：zh 开头取中文，其它取英文', () => {
  assert.equal(localMossDeployPrompt('zh-CN'), MOSS_DEPLOY_PROMPT_ZH);
  assert.equal(localMossDeployPrompt('zh'), MOSS_DEPLOY_PROMPT_ZH);
  assert.equal(localMossDeployPrompt('en'), MOSS_DEPLOY_PROMPT_EN);
  assert.equal(localMossDeployPrompt('fr'), MOSS_DEPLOY_PROMPT_EN);
  // 空值按默认中文
  assert.equal(localMossDeployPrompt(''), MOSS_DEPLOY_PROMPT_ZH);
  assert.notEqual(MOSS_DEPLOY_PROMPT_ZH, MOSS_DEPLOY_PROMPT_EN);
});

test('部署提示词：中英两份都非空且覆盖真实契约关键项', () => {
  for (const [lang, text] of [['zh', MOSS_DEPLOY_PROMPT_ZH], ['en', MOSS_DEPLOY_PROMPT_EN]]) {
    assert.ok(text.length > 400, `${lang} prompt too short (${text.length})`);
    for (const token of CRITICAL_TOKENS) {
      assert.ok(text.includes(token), `${lang} prompt missing "${token}"`);
    }
  }
  // 中英都要如实写明：Stand 不自动安装 MOSS / 引擎配置需手动完成
  assert.match(MOSS_DEPLOY_PROMPT_ZH, /不会自动安装/);
  assert.match(MOSS_DEPLOY_PROMPT_ZH, /手动完成/);
  assert.match(MOSS_DEPLOY_PROMPT_EN, /does not install/);
  assert.match(MOSS_DEPLOY_PROMPT_EN, /manual step/i);
});

test('提示词写入内容可被剪贴板写入口接受（非空字符串，含换行）', () => {
  for (const text of [MOSS_DEPLOY_PROMPT_ZH, MOSS_DEPLOY_PROMPT_EN]) {
    assert.equal(typeof text, 'string');
    assert.ok(text.trim().length > 0);
    assert.ok(text.includes('\n'));
    assert.ok(!text.includes('undefined') && !text.includes('{brand}'));
  }
});

test('i18n：recording.moss.* 双语言键齐全且非空', () => {
  const keys = [
    'recording.moss.hint',
    'recording.moss.copyBtn',
    'recording.moss.copiedToast',
    'recording.moss.copyFailedToast',
  ];
  for (const key of keys) {
    assert.equal(typeof zhCN[key], 'string', `zh-CN missing ${key}`);
    assert.ok(zhCN[key].trim().length > 0, `zh-CN empty ${key}`);
    assert.equal(typeof en[key], 'string', `en missing ${key}`);
    assert.ok(en[key].trim().length > 0, `en empty ${key}`);
  }
  // 中文 hint 保持在 L1 就地上限内（explanatory-copy-spec：40 字）
  assert.ok([...zhCN['recording.moss.hint']].length <= 40, 'zh hint exceeds 40 chars');
  assert.ok([...en['recording.moss.hint']].length <= 160, 'en hint exceeds 160 chars');
});
