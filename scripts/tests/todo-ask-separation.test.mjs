// todo-ask-separation.test.mjs — 待办分离纪律的节点级断言（2026-11-22 作者令）。
// 运行：node --test scripts/tests/todo-ask-separation.test.mjs
// 零依赖、不跑 sbt、不起引擎：只读源码断言分组命名与判据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const sched = read('src/main/resources/web/js/scheduled-task.js');
const zh = read('src/main/resources/web/js/locales/zh-CN.js');
const en = read('src/main/resources/web/js/locales/en.js');

test('AskUser 转入组使用独立命名键，旧 grpDecision 键已退役', () => {
  for (const [name, src] of [['zh-CN', zh], ['en', en]]) {
    assert.match(src, /'todo\.grpAskConverted':/, `${name} 缺 todo.grpAskConverted`);
    assert.doesNotMatch(src, /'todo\.grpDecision':/, `${name} 仍残留 todo.grpDecision`);
  }
});

test('旧待办分组渲染已随 legacy todo 退役（问句转入面不再混入待办）', () => {
  // s4 批（2026-12-11，c21ec9316）整批退役旧调度器/待办面：todoGroupOf / 旧待办分组渲染
  // 与 scheduled-task.js 的待办宿主一起删除，现 scheduled-task.js 只是 EventTask 面板壳。
  // 本组断言由「旧分组映射」改为「退役面不得回潮」：问句转入不再有待办分组入口。
  assert.doesNotMatch(sched, /todoGroupOf|todo\.grpAskConverted|todo\.grpPlan|todo\.grpDecision/);
  assert.match(sched, /mountAutoTaskPanel/);
});

test('旧 ask- 镜像行判据已退役：todoStore 只剩 EventTask 状态仓', () => {
  assert.doesNotMatch(sched, /askRequestIdOf|return 'decision'|return 'plan'/);
  assert.doesNotMatch(store, /askRequestIdOf|grpAskConverted/);
  assert.match(store, /listEventTasks/);
});

test('转入组与计划组的中文文案不同形（分离可见）', () => {
  const pick = (k) => zh.match(new RegExp(`'${k}': '([^']+)'`))?.[1];
  assert.ok(pick('todo.grpAskConverted'));
  assert.notEqual(pick('todo.grpAskConverted'), pick('todo.grpPlan'));
});

const store = read('src/main/resources/web/js/todoStore.js');
const prompt = read('src/main/scala/nebflow/prompts/PromptCatalog.scala');

test('计数口径：转入问句不再进角标（旧 Legacy todo 计数器随退役面删除，见证符号不得回潮）', () => {
  // 旧 countable/openCount/overdueCount/dueTodayCount/openCountOf 已随 legacy todo 面删除
  // （c21ec9316）；scheduled-task.js 的角标只数 EventTask 运行态。
  for (const sym of ['function countable(', 'function openCount(', 'function overdueCount(', 'function dueTodayCount(', 'function openCountOf(']) {
    assert.equal(store.includes(sym), false, `旧待办计数器 ${sym} 不得回潮`);
  }
  assert.match(sched, /todoStore\.eventTasks\(\)\.filter\(\(t\) => t\.status === 'running'\)/);
});

test('提示词不再一句话把待办与提问混为一谈，且写明待裁定优先 AskUser', () => {
  assert.doesNotMatch(prompt, /Todos \/ questions \/ decisions all go through AskUserQuestion/);
  assert.match(prompt, /Pending decisions the author must rule on go through AskUserQuestion first/);
  assert.match(prompt, /design recommendations and future plans/);
});
