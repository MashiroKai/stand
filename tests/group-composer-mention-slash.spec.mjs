// group-composer-mention-slash.spec.mjs — 群聊输入框 @ 候选与 / 命令面板修复（#5883，
// 作者 2026-12-22 手机实拍反馈）+ 上拉面板换装站内统一行家族（#5895，作者令
// 「主要是这个上拉面板 我们不是有统一设计吗，怎么群聊自己又设计了一个」）定向
// spec（node:test，无浏览器）。
//
// 覆盖作者令五件（逐字）：
//   ① 「没有限定在群内有的 bot 的范围」—— 群 @ 候选 = 群 Bot 名册 + 群成员，
//      全局 Bot 快照零兜底（merge 函数行为 = group-mention-targets.test.mjs，此处
//      钉住消费点 wiring：groupMentionTargetsOf 两腿都来自当前群）；
//   ② 「也要能@群友」—— 成员腿接线（弹层 async loader + 同步 targets 同源）；
//   ③ 「用了专门的样式」—— 群弹层行零徽标（智能体蓝徽退役）+ 已插入 @ 芯片无边框；
//   ④ 「不要有#误触发」—— fm 群窗 view 级触发符白名单只放行 `@`，输入 `#` 不弹层
//      （tokenComplete.__test.activeSpec 行为断言）；
//   ⑤ 「/命令 要有可见说明限制 最多一行」—— 说明单行钳（#5895 起由统一行家族
//      摘要槽 `.fm-conv-summary` 自带）+ 完整说明 title 悬浮。
//
// #5895 统一面板（行家族换装）：`.mention-item.fm-row` / `.slash-item.fm-row`
// 行格阵 = css/friends.css `.fm-row` 单源；头像槽 = fm-avatar-18 图标位小档；
// 行节奏 = 单行（名字 + 说明同线 + 行内 chip，popup 作用域覆写 input.css）；
// 弹层壳几何 = .stand-select-menu 家族档（radius card-md + padding 6px）；
// 自造行块（.mention-path/.slash-desc/--dd-row-*）零残留。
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

test('⑤ / 命令说明单行钳：.fm-conv-summary（统一行家族摘要槽自带）与 .slash-when 不换行 + 省略号截断', () => {
  // #5895：说明行的单行钳由统一行家族摘要槽 `.fm-conv-summary` 自带
  // （css/friends.css 家族块，与消息列表/转发选择器同源），`.slash-desc` 自造块退役
  // —— 钳的真相源只有家族这一份。
  const family = read('css/friends.css');
  const famAt = family.indexOf('\n.fm-conv-summary {');
  const famBlock = family.slice(famAt, family.indexOf('}', famAt));
  assert.match(famBlock, /min-width:\s*0/, '.fm-conv-summary 家族块 min-width:0（钳可生效）');
  assert.match(famBlock, /white-space:\s*nowrap/, '.fm-conv-summary 家族块单行不换行');
  assert.match(famBlock, /overflow:\s*hidden/, '.fm-conv-summary 家族块溢出隐藏');
  assert.match(famBlock, /text-overflow:\s*ellipsis/, '.fm-conv-summary 家族块省略号截断');
  const css = read('css/input.css');
  const at = css.indexOf('.slash-when {');
  const block = css.slice(at, css.indexOf('}', at));
  assert.match(block, /white-space:\s*nowrap/, '.slash-when 单行不换行');
  assert.match(block, /overflow:\s*hidden/, '.slash-when 溢出隐藏');
  assert.match(block, /text-overflow:\s*ellipsis/, '.slash-when 省略号截断');
});

test('⑤ 完整说明可读：斜杠面板行渲染给 .fm-conv-summary/.slash-when 挂 title（悬浮/长按）', () => {
  const src = read('js/input/slashCommands.js');
  const renderStart = src.indexOf('export function updateSlashDropdown');
  const render = src.slice(renderStart, src.indexOf('export function closeSlashDropdown'));
  // 源里 title 以拼接变量落位（descTitle/whenTitle），断言拼接形而非渲染后串。
  assert.match(render, /class="fm-conv-summary"' \+ descTitle/, '插件行与命令行的说明 span 都要挂 title');
  assert.match(render, /class="slash-when"' \+ whenTitle/, 'whenToUse 行同样挂 title');
  assert.match(render, /escapeHtml\(item\.desc\)/, 'title 内容同样过转义（单源 escapeHtml）');
});

// ── #5895 统一面板换装（行家族单源）静态断言 ─────────────────────────────

test('#5895 ① 行家族换装：两浮层行都挂 .fm-row（几何/hover/选中态单源 css/friends.css）', () => {
  const tk = read('js/tokenComplete.js');
  assert.match(tk, /className = 'mention-item fm-row'/, '@ 候选行 = .mention-item 标记 + .fm-row 家族');
  const sc = read('js/input/slashCommands.js');
  assert.match(sc, /'slash-item fm-row'/, '/ 命令行 = .slash-item 标记 + .fm-row 家族');
  assert.match(sc, /setAttribute\('aria-selected'/, '/ 行选中态走 §10 aria-selected（--ds-row-active 家族钩子）');
});

test('#5895 ② 头像槽 = 图标位小档：buildItem 向渲染器传 fm-avatar-18 档尺寸', () => {
  const tk = read('js/tokenComplete.js');
  assert.match(tk, /MENTION_ROW_AVATAR_PX = 18/, '候选行头像 = 18px 图标位档（与 / 面板行内 chip 同高，不撑行）');
  assert.match(tk, /item\.renderAvatar\(MENTION_ROW_AVATAR_PX\)/, '尺寸经 renderAvatar(size) 透传给各单源渲染器');
  const sc = read('js/input/slashCommands.js');
  assert.match(sc, /class="fm-row-name"/, '/ 命令名走 .fm-row-name 家族字阶');
  assert.match(sc, /class="fm-row-meta"/, '/ 行主体走 .fm-row-meta 家族槽');
});

test('#5895 ②′ 行节奏统一（验收令 22:39「像斜杆命令那样」）：两浮层行 = 单行（名字+说明同线+行内 chip）', () => {
  const css = read('css/input.css');
  // popup 作用域单行覆写块：meta 成一条 flex 线，家族包装层 display:contents 退位。
  const metaAt = css.indexOf('#slash-dropdown .fm-row-meta,\n#mention-dropdown .fm-row-meta {');
  assert.ok(metaAt > 0, '两浮层 .fm-row-meta 单行覆写共块在场');
  const metaBlock = css.slice(metaAt, css.indexOf('}', metaAt));
  assert.match(metaBlock, /display:\s*flex/, '行主体 = flex 线（名字→badges→说明同行）');
  assert.match(metaBlock, /align-items:\s*center/, '行内垂直居中（图标位小头像不撑行）');
  const contentsAt = css.indexOf('#slash-dropdown .fm-conv-top,\n#mention-dropdown .fm-conv-top,');
  assert.ok(contentsAt > metaAt, '家族包装层退位块紧随其后');
  const contentsBlock = css.slice(contentsAt, css.indexOf('}', contentsAt));
  assert.match(contentsBlock, /display:\s*contents/, '.fm-conv-top/-bottom 在浮层行内退位（单行节奏）');
  // 名字正常字重（作者令「名字正常字重」）——仅浮层作用域，会话行 500 不动。
  const nameAt = css.indexOf('#slash-dropdown .fm-row-name,\n#mention-dropdown .fm-row-name {');
  const nameBlock = css.slice(nameAt, css.indexOf('}', nameAt));
  assert.match(nameBlock, /font-weight:\s*400/, '浮层行名字 = 正常字重 400（作者令）');
  // 说明槽钳 = 家族单源（friends.css .fm-conv-summary），浮层零第二真相源。
  assert.doesNotMatch(css.slice(metaAt, nameAt + 200), /\.fm-conv-summary\s*\{/, '浮层块不给摘要槽重写钳（家族单源）');
});

test('#5895 ②″ @ 弹层锚 = 输入条本体（宽面，与 / 面板同语义）：fmComposer 锚 .fm-input-bar', () => {
  const fc = read('js/messages/fmComposer.js');
  assert.match(fc, /dropdownHost:\s*\(\)\s*=>\s*input\.closest\('\.fm-input-bar'\)/,
    'fm 群窗弹层锚 = .fm-input-bar（跨 composer 宽面；.fm-input-wrap 窄包退役）');
  const fr = read('css/friends.css');
  const barAt = fr.indexOf('.fm-input-bar {');
  const barBlock = fr.slice(barAt, fr.indexOf('}', barAt));
  assert.match(barBlock, /position:\s*relative/, '.fm-input-bar = absolute 宿主（弹层锚定语义单点）');
});

test('#5895 ③ 弹层壳 = 统一下拉家族档：radius card-md + padding 6px + 行距 2px', () => {
  const css = read('css/input.css');
  const at = css.indexOf('#slash-dropdown,\n#mention-dropdown {');
  assert.ok(at > 0, '容器共块仍在');
  const block = css.slice(at, css.indexOf('}', at));
  assert.match(block, /border-radius:\s*var\(--ds-radius-card-md\)/, '圆角 = .stand-select-menu 家族档 card-md');
  assert.match(block, /padding:\s*6px;/, '内距 = .stand-select-menu/.nf-anchor-menu 家族档 6px');
  assert.match(block, /max-height:\s*min\(320px, 60vh\)/, '最大高 = .stand-select-menu 家族档');
  assert.doesNotMatch(css, /--dd-row-[a-z-]+\s*:/, '🔴 旧自造行 wash 变量零残留');
  assert.doesNotMatch(css, /\.slash-desc \{|\.mention-path \{|\.mention-avatar \{|\.mention-name \{/, '🔴 旧自造行块零残留（样式真相源只剩家族）');
});

test('弹层标题词条随候选域更新：两语言表都改成「成员与 Bot」域', () => {
  const zh = read('js/locales/zh-CN.js');
  const en = read('js/locales/en.js');
  assert.match(zh, /'messages\.groupMentionTitle': '本群可 @ 的成员与 Bot'/);
  assert.match(en, /'messages\.groupMentionTitle': 'Members & bots you can @'/);
});
