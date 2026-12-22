// group-composer-mention-slash.spec.mjs — 群聊输入框 @ 候选与 / 命令面板修复（#5883，
// 作者 2026-12-22 手机实拍反馈）定向 spec（node:test，无浏览器）。
//
// 覆盖作者令五件（逐字）：
//   ① 「没有限定在群内有的 bot 的范围」—— 群 @ 候选 = 群 Bot 名册 + 群成员，
//      全局 Bot 快照零兜底（merge 函数行为 = group-mention-targets.test.mjs，此处
//      钉住消费点 wiring：groupMentionTargetsOf 两腿都来自当前群）；
//   ② 「也要能@群友」—— 成员腿接线（弹层 async loader + 同步 targets 同源）；
//   ③ 「用了专门的样式」—— 群弹层行零徽标（智能体蓝徽退役）+ 已插入 @ 芯片无边框；
//   ④ 「不要有#误触发」—— fm 群窗 view 级触发符白名单只放行 `@`，输入 `#` 不弹层
//      （tokenComplete.__test.activeSpec 行为断言）；
//   ⑤ 「/命令 要有可见说明限制 最多一行」—— .slash-desc/.slash-when 单行钳 +
//      完整说明 title 悬浮。
//
// 跑法：node --test tests/group-composer-mention-slash.spec.mjs

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
const read = (p) => readFileSync(join(web, p), 'utf8');

// ── ④ tokenComplete.activeSpec 触发符白名单（行为断言）────────────────────
// tokenComplete.js 顶层挂 window/document 监听、i18n.js 顶层读 localStorage ——
// node 环境先给最小桩，再动态 import（registerProvider/__test 都是导出面）。
let tokenComplete = null;
test.beforeEach(async () => {
  if (tokenComplete) return;
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  globalThis.document = { addEventListener() {}, removeEventListener() {}, getElementById: () => null };
  tokenComplete = await import('../src/main/resources/web/js/tokenComplete.js');
});
test.afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.localStorage;
});

const inputLike = (value) => ({ value, selectionStart: value.length, selectionEnd: value.length });

test('④ fm 群窗触发符白名单只放行 @：输入 # 时 activeSpec 返回 null（不弹层）', () => {
  const { registerProvider, __test } = tokenComplete;
  // 注册与线上同形的两个 provider（'@' botComplete / '#' mention·todo）。
  registerProvider({ id: 't-at', trigger: '@', titleKey: 'x', emptyKey: 'x', load: async () => [] });
  registerProvider({ id: 't-hash', trigger: '#', titleKey: 'x', emptyKey: 'x', load: async () => [] });
  const atHash = inputLike('#');
  const atAt = inputLike('@');
  // fm 群窗 view 级白名单（fmComposer.js dom.triggers = ['@']）：
  assert.equal(__test.activeSpec(atHash, false, ['@']), null, '# 必须被白名单挡住（零弹层）');
  assert.equal(__test.activeSpec(atAt, false, ['@'])?.trigger, '@', '@ 照常触发');
  // 主会话视图（不设白名单）：'@'/'#' 面零影响。
  assert.equal(__test.activeSpec(atHash, false)?.trigger, '#');
  assert.equal(__test.activeSpec(atAt, false)?.trigger, '@');
});

// ── 静态 wiring 断言（源级）───────────────────────────────────────────────

test('① 群候选域：groupMentionTargetsOf 两腿均来自当前群（名册 + 成员缓存），零全局快照', () => {
  const src = read('js/messages.js');
  const fn = src.slice(src.indexOf('function groupMentionTargetsOf'), src.indexOf('function groupMentionTargetsOf') + 600);
  assert.match(fn, /cachedGroupBotRoster\(/, '腿① = 本群 Bot 名册');
  assert.match(fn, /cachedGroupMemberCellsOf\(/, '腿② = 本群成员缓存');
  assert.doesNotMatch(fn, /getMentionTargetsSnapshot\(/, '🔴 全局 Bot 快照兜底腿必须已删除');
});

test('② 成员腿真实数据源：缓存读 = hydrateGroupSenderNames 写的同一份 localStore 名册', () => {
  const src = read('js/messages.js');
  assert.match(src, /readRoster\('groupMembers:' \+ String\(convId \|\| ''\)\)/,
    '成员同步腿 = 开窗装载的群成员名册快照（同一键、同一份数据）');
  assert.match(src, /async function groupMentionCompleteItemsOf/,
    '弹层腿 async（缓存缺席时可一次兜底拉成员名册）');
  assert.match(src, /fetchGroupMemberCellsOnce/,
    '弹层缓存缺席兜底腿存在（禁每次按键打网关：仅缺缓存时一次）');
});

test('③ 群弹层行零徽标：groupMentionCompleteItemsOf 不再产出 badges（智能体蓝徽退役）', () => {
  const src = read('js/messages.js');
  const fnStart = src.indexOf('async function groupMentionCompleteItemsOf');
  const fnEnd = src.indexOf('groupMentionMissesOf', fnStart);
  const fn = src.slice(fnStart, fnEnd);
  assert.doesNotMatch(fn, /badges\s*:/, '弹层候选行禁止再挂 badges（主会话 @ 面不受影响）');
  assert.match(fn, /kind: 'friend'/, '成员候选行 kind = friend');
  assert.match(fn, /createFriendMentionAvatarElement/, '成员头像走既有单点渲染器');
});

test('③ 已插入 @ 芯片无边框：.composer-bot-chip 亮/暗两档都无 border（既往令沿用）', () => {
  const css = read('css/input.css');
  const lightAt = css.indexOf('.composer-bot-chip {');
  const light = css.slice(lightAt, css.indexOf('}', lightAt));
  const darkAt = css.indexOf('html[data-theme="dark"] .composer-bot-chip {');
  const dark = css.slice(darkAt, css.indexOf('}', darkAt));
  assert.match(light, /border:\s*none/, '亮档 chip 无边框');
  assert.doesNotMatch(dark, /border(-color)?\s*:/, '暗档 chip 不再写任何描边声明');
});

test('④ fm 群窗视图声明 triggers 白名单（fmComposer 接线）', () => {
  const src = read('js/messages/fmComposer.js');
  assert.match(src, /triggers:\s*\['@'\]/, 'fm 群窗 mentionView 只放行 @ 触发符');
  assert.match(src, /titleKey: 'messages\.groupMentionTitle'/, '群域标题词条沿用');
});

test('⑤ / 命令说明单行钳：.slash-desc 与 .slash-when 不换行 + 省略号截断', () => {
  const css = read('css/input.css');
  for (const cls of ['.slash-desc', '.slash-when']) {
    const at = css.indexOf(cls + ' {');
    const block = css.slice(at, css.indexOf('}', at));
    assert.match(block, /white-space:\s*nowrap/, `${cls} 单行不换行`);
    assert.match(block, /overflow:\s*hidden/, `${cls} 溢出隐藏`);
    assert.match(block, /text-overflow:\s*ellipsis/, `${cls} 省略号截断`);
  }
});

test('⑤ 完整说明可读：斜杠面板行渲染给 .slash-desc/.slash-when 挂 title（悬浮/长按）', () => {
  const src = read('js/input/slashCommands.js');
  const renderStart = src.indexOf('export function updateSlashDropdown');
  const render = src.slice(renderStart, src.indexOf('export function closeSlashDropdown'));
  // 源里 title 以拼接变量落位（descTitle/whenTitle），断言拼接形而非渲染后串。
  assert.match(render, /class="slash-desc"' \+ descTitle/, '插件行与命令行的说明 span 都要挂 title');
  assert.match(render, /class="slash-when"' \+ whenTitle/, 'whenToUse 行同样挂 title');
  assert.match(render, /escapeHtml\(item\.desc\)/, 'title 内容同样过转义（单源 escapeHtml）');
});

test('弹层标题词条随候选域更新：两语言表都改成「成员与 Bot」域', () => {
  const zh = read('js/locales/zh-CN.js');
  const en = read('js/locales/en.js');
  assert.match(zh, /'messages\.groupMentionTitle': '本群可 @ 的成员与 Bot'/);
  assert.match(en, /'messages\.groupMentionTitle': 'Members & bots you can @'/);
});
