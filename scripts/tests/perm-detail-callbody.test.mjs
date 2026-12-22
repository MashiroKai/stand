// perm-detail-callbody.test.mjs — #5819 kill-gate 转人工卡批：`callBodyOf` 的引擎正文兜底腿。
//
// 背景：kill-gate 转人工卡改走标准权限卡通道（引擎下发 toolName/permDetail），卡的事实
// 正文（会话/检出读数/判官判词/批准后果）放在 `permDetail.command`，但请求**不带工具参数**
// （input 为空）。改前 `callBodyOf` 只在 Bash/Curl 分支读 `detail.command`，其余工具落到
// 「参数 JSON」腿 ⇒ 无参数的宿主合成卡正文恒空，事实块整块不渲染——正是作者报障的
// 「卡面信息太少」的渲染侧一半。兜底规则：请求载荷没有参数（obj == null）且引擎给了
// `detail.command` ⇒ 直接上卡；工具卡（带 input）不受影响，正文仍按既有分支从参数投影。
//
// 载体：node 直跑——被测代码从真实源文件读取（不抄副本）；唯一依赖 dom.js 的
// `setHtmlTree` 按 ask-report-face.test.mjs 同款 data:URL 桩替换。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function loadPermDetail() {
  if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
  if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
      createElement: () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {} }),
    };
  }
  const file = new URL('../../src/main/resources/web/js/permDetail.js', import.meta.url);
  const source = await readFile(file, 'utf8');
  const stub = 'const setHtmlTree = () => {};';
  const stripped = source.replace(/^import [^;]+ from '\.\/[^']+';.*$/gm, '');
  return import('data:text/javascript,' + encodeURIComponent(stub + '\n' + stripped));
}

test('#5819: no-input card (kill-gate) renders the engine-projected body verbatim', async () => {
  const { callBodyOf } = await loadPermDetail();
  const body = ['会话：delegate-stand-2c18418b（Delegate / Stuck）', '判官说：长时间无活动且在飞调用不退出'].join('\n');
  const r = callBodyOf('取消在飞 LLM 调用', null, { tool: 'kill-gate', command: body });
  assert.equal(r.text, body);
  assert.equal(r.note, '');
});

test('#5819: engine body also wins when input is an empty object (no parameters to project)', async () => {
  const { callBodyOf } = await loadPermDetail();
  const r = callBodyOf('取消在飞 LLM 调用', {}, { tool: 'kill-gate', command: '事实正文' });
  assert.equal(r.text, '事实正文');
});

test('tool cards with input keep the existing projection (engine command not consulted for the tail branch)', async () => {
  const { callBodyOf } = await loadPermDetail();
  const r = callBodyOf('Read', { file_path: '/a/b.md', query: 'x' }, { tool: 'Read', command: 'ENGINE' });
  assert.deepEqual(JSON.parse(r.text), { query: 'x' });
});

test('Bash card body comes from input.command when the engine sends no projection (unchanged)', async () => {
  const { callBodyOf } = await loadPermDetail();
  const r = callBodyOf('Bash', { command: 'ls -la' }, { tool: 'Bash' });
  assert.equal(r.text, 'ls -la');
});

test('Bash card engine projection wins over input (pre-existing contract: raw || cmd)', async () => {
  const { callBodyOf } = await loadPermDetail();
  const r = callBodyOf('Bash', { command: 'ls -la' }, { tool: 'Bash', command: 'ENGINE' });
  assert.equal(r.text, 'ENGINE');
});

test('Bash card with no input still honors the engine projection (unchanged contract)', async () => {
  const { callBodyOf } = await loadPermDetail();
  const r = callBodyOf('Bash', null, { tool: 'Bash', command: '引擎投影的命令' });
  assert.equal(r.text, '引擎投影的命令');
});
