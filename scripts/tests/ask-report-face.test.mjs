// ask-report-face.test.mjs — ask 显示面 report 块退役哨兵（retire-report-block PR B 重写）
//
// 历史：等级泄露修复批（2026-12-11）为 temp / ask 显示面钉了「平衡块只显块内」的
// 收敛面（AF-1..AF-5）。retire-report-block PR B（design §5）把 `<report>` 块体系
// 整体退役——ask 面与主会话一样原文直通，`reportFaceText` 与 `extractOutputInner`
// 已删除。本文件翻转为**退役哨兵**：
//
//   AF-1 utils.js 零 report 抽取残留（RE_OUTPUT_PAIR / extractOutputInner /
//        _outputTagsBalanced* / `report:` 选项）。
//   AF-2 askDialog.js 零 report 面（reportFaceText 不在场、不引 outputTag.js）。
//   AF-3 ask 面唯一 HTML 落点 setMarkdownHtml 对 `<report>` 记号原文直通：
//        文本不做块内抽取（源码级：setMarkdownHtml 内不出现 report/块 判据）。
//
// 载体：node 直跑——被测代码从**真实源文件**读取（不抄副本，改产品源本测即红）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const utilsSrc = readFileSync('src/main/resources/web/js/utils.js', 'utf8');
const askSrc = readFileSync('src/main/resources/web/js/askDialog.js', 'utf8');

test('AF-1 utils.js carries no report extraction remnants', () => {
  assert.ok(!/RE_OUTPUT_PAIR/.test(utilsSrc), 'RE_OUTPUT_PAIR must be gone');
  assert.ok(!/extractOutputInner/.test(utilsSrc), 'extractOutputInner must be gone');
  assert.ok(!/_outputTagsBalanced/.test(utilsSrc), '_outputTagsBalanced* must be gone');
  assert.ok(!/reportFaceText/.test(utilsSrc), 'reportFaceText must not live in utils.js');
});

test('AF-2 askDialog.js carries no report face and no outputTag import', () => {
  assert.ok(!/reportFaceText/.test(askSrc), 'reportFaceText must be gone from askDialog.js');
  assert.ok(!/outputTag\.js/.test(askSrc), 'askDialog.js must not import the deleted outputTag.js');
});

test('AF-3 setMarkdownHtml renders the raw source verbatim (no block extraction)', () => {
  const at = askSrc.indexOf('function setMarkdownHtml');
  assert.ok(at >= 0, 'setMarkdownHtml not found');
  const body = askSrc.slice(at, askSrc.indexOf('\n}', at) + 2);
  assert.ok(/renderMarkdown\s*\(\s*src/.test(body), 'setMarkdownHtml must render the raw src');
  const code = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
  assert.ok(!/report/i.test(code), 'setMarkdownHtml must carry no report-specific branch');
});
