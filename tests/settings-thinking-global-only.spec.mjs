// settings-thinking-global-only.spec.mjs — 思考配置「按角色，绝不按模型」钉
// （settings-panel-fourfix 批 ①件，作者令 2026-10-29 逐字：「不要每个模型都能
// 配置思考模式」。thinking-mode-gap 阶段 2 批 2026-12-14 作者拍板修订：思考
// 按**角色**配置——全局三类默认槽（模型→思考成对）/ Bot 主会话与子智能体 / Temp
// 临时会话 / 会话手选——但**模型库里仍不得出现任何按模型的思考配置控件**；端点
// 能力表（GET /api/models/thinking-caps）只是如实标注数据，不是配置面。
//
// 形态：源级断言（check-provider-modellist.mjs 同族）。
//
// 语义钉：
//   G1 per-model 模块文件不存在（js/sidebar/modelThinkingSelect.js 已删）
//   G2 sidebar.js 不再 import / 调用任何 modelThinkingSelect* 面；
//      renderProviderCard 的模型行模板无 <select 控件
//   G3 两份 locale 均无 per-model 思考键（thinkingPerModel/Inherit/Effective/
//      ForcedBadge/MediumMap）
//   G4 全局配置点在位：settings.thinkingMode 下拉（#cfg-thinking-effort）
//      + 其 setThinking 全局写路（payload 不带 provider/model 键）+ 档位键齐全
//   R1 角色级成对控件在位（阶段 2 批，样张视图②）：modelPanel.js 三类槽
//      （bot-default/subagent/small-llm）的思考下拉（mp-settings-role-thinking）
//      + Temp 临时会话独立思考行（data-role=temp-thinking，模型格禁用）
//   R2 思考写路只认**槽位**：modelPanel.js 的思考写面 = PUT /api/agents/<slot>/
//      thinking（角色键）；全仓无「按模型写思考」的任何通道
//   R3 Bot 页只留子智能体思考一格（作者令 2026-12-14「Bot 资料页只调整子智能体的
//      模型」：主会话思考行退役）：botMode.js 建/编两表单只播种子智能体思考 +
//      写路字段；mainThinking 面内零出现（API 双通道参数与 undefined 守卫保留）；
//      说明行 hint 已去（作者令）
//   R4 浮层单点实现 + 口径 A + **浮层内无小字说明**（作者令 2026-12-14：样式
//      照基线 b2bda4f6b，映射在后端做、前端不展示实发去向）：buildThinkMenuInto
//      单点；菜单行只有档位名（无 mark/sub/tooltip）；不可关模型「关」行禁用
//      但无字；弹层宽度照基线（主 180/140、ask 200/132）；能力表仍只读投影
//      （唯一消费面 = off 禁用判定）
//   R5 阶段 2 双语键齐全（thinking.slotFollow/tempTitle/…、bot.subagentThinking）；
//      小字标注键已退役（capUnverified/capKnob/capMapped/offBlockedMark/
//      wireNote/mappedNote/tempInfo/mainThinking/mainThinkingHint/(subagentThinkingHint) 不存在）
//
// Run: npx playwright test tests/settings-thinking-global-only.spec.mjs

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(REPO_ROOT, 'src', 'main', 'resources', 'web');

const read = (p) => fs.readFileSync(path.join(WEB, p), 'utf8');

test('G1. per-model thinking 模块文件已删除', () => {
  expect(fs.existsSync(path.join(WEB, 'js', 'sidebar', 'modelThinkingSelect.js'))).toBe(false);
});

test('G2. sidebar.js 零 per-model 思考接线，模型行模板无 select', () => {
  const src = read(path.join('js', 'sidebar.js'));
  expect(src).not.toContain('modelThinkingSelect');
  expect(src).not.toContain('cfg-model-thinking');
  expect(src).not.toContain('cfg-thinking-forced-badge');
  // provider 卡片模型行模板单源 = js/cfgProviderCard.js 的 providerCardHTML
  // （sidebar.js 经 sidebar/providerPanel.js 消费该共用组件渲染卡片列表）：
  // 名称 + vision 位，无任何 select。
  const card = read(path.join('js', 'cfgProviderCard.js'));
  expect(card).toContain('export function providerCardHTML');
  const rowStart = card.indexOf('<div class="cfg-model-row"');
  expect(rowStart).toBeGreaterThan(-1);
  const rowBlock = card.slice(rowStart, rowStart + 600);
  expect(rowBlock).toContain('cfg-model-name');
  expect(rowBlock).toContain('cfg-model-vision');
  expect(rowBlock).not.toContain('<select');
});

test('G3. locale 无 per-model 思考键', () => {
  for (const f of ['js/locales/zh-CN.js', 'js/locales/en.js']) {
    const src = read(f);
    for (const key of ['thinkingPerModel', 'thinkingInherit', 'thinkingEffective', 'thinkingForcedBadge', 'thinkingMediumMap']) {
      expect(src).not.toContain(`'settings.${key}'`);
    }
  }
});

test('G4. 全局唯一配置点在位且写路是全局键', () => {
  const src = read(path.join('js', 'sidebar.js'));
  // 全局下拉渲染 + 全局 setThinking（payload 无 provider/model 键 = 引擎全局腿）。
  expect(src).toContain("id=\"cfg-thinking-effort\"");
  const handlerAt = src.indexOf("getElementById('cfg-thinking-effort')");
  expect(handlerAt).toBeGreaterThan(-1);
  const handler = src.slice(handlerAt, handlerAt + 600);
  expect(handler).toContain("sendWs({ type: 'setThinking', thinking: state.thinkingMode })");
  expect(handler).not.toContain('provider');
  expect(handler).not.toContain('model');
  // 档位键（全局下拉的选项面）在两份 locale 齐全。
  for (const f of ['js/locales/zh-CN.js', 'js/locales/en.js']) {
    const loc = read(f);
    expect(loc).toContain("'settings.thinkingMode'");
    for (const lvl of ['off', 'minimal', 'low', 'medium', 'high', 'max']) {
      expect(loc).toContain(`'settings.thinkingEffort.${lvl}'`);
    }
  }
});

test('R1. 角色级成对控件在位：三槽思考下拉 + Temp 模型思考成对行', () => {
  const src = read(path.join('js', 'modelPanel.js'));
  // 槽内思考控件单点构建器 + 样式类（三槽共用）。
  expect(src).toContain('function buildSlotThinkingControl(');
  expect(src).toContain('mp-settings-role-thinking');
  // 三类槽各自接线（bot-default/subagent 在 renderSettingsRoleSelector，small-llm 在其行构建器）。
  const roleWiring = src.indexOf('buildSlotThinkingControl(role, st.data.thinking');
  expect(roleWiring).toBeGreaterThan(-1);
  expect(src).toContain('buildSlotThinkingControl(SMALL_LLM');
  // Temp 临时会话成对行（作者令 2026-12-14 10:15「temp 的模型跟 bot 一样可配」，
  // 推翻口径 B 的禁用模型格）：行构建器 + draft 流接入 + 模型格可配
  // （与其它槽位同一 buildSlotModelSelect 单点，无禁用、无「跟随 Bot 默认 · X」显示格）。
  expect(src).toContain('function buildTempThinkingRow(');
  expect(src).toContain("row.dataset.role = 'temp-thinking'");
  expect(src).toContain('draft.appendChild(buildTempThinkingRow(');
  const tempRow = src.slice(src.indexOf('function buildTempThinkingRow('), src.indexOf('function buildSmallLlmRow('));
  expect(tempRow).toContain("buildSlotModelSelect('temp', st)");
  expect(tempRow).toContain("buildSlotThinkingControl('temp', st.data.thinking)");
  expect(tempRow).not.toContain('disabled = true');
  expect(tempRow).not.toContain('tempModelFollow');
  // 模型下拉单点：Temp 与角色行共用（同 confirm/putChain 写流）。
  expect(src).toContain('function buildSlotModelSelect(');
  expect(src).toContain('row.appendChild(buildSlotModelSelect(role, st))');
});

test('R2. 思考写路只认槽位，全仓无按模型写思考通道', () => {
  const mp = read(path.join('js', 'modelPanel.js'));
  // 写面 = PUT /api/agents/<slot>/thinking（角色键；引擎 isThinkingSlot 闸）。
  expect(mp).toContain('/api/agents/${encodeURIComponent(role)}/thinking');
  // 读面 = temp 并入 fetchAllRoles 单点（GET /api/agents/:role/model 响应含
  // thinking 字段——作者令 2026-12-14「temp 的模型跟 bot 一样可配」后模型+思考
  // 单源同读；口径 B 的 fetchTempThinking 独立读面已退役）。
  expect(mp).toContain("[...ROLES, SMALL_LLM, 'temp'].map((role) => fetchModelOf(role, onUpdate))");
  expect(mp).not.toContain('fetchTempThinking');
  // 作者令 2026-12-14：能力表只剩 composerCapsules 的 off 禁用判定消费面——
  // modelPanel 不再拉取/标注（无 thinking-caps 引用）。
  expect(mp).not.toContain('/api/models/thinking-caps');
  // 🔴 红线：写思考的 URL 模板不得出现「模型 ref」插值——槽位名才出现在
  // thinking 写路里（putSlotThinking 的 role 参数只来自槽名字面量）。
  for (const call of mp.matchAll(/\/api\/agents\/\$\{[^}]+\}\/thinking/g)) {
    const inside = call[0];
    expect(inside).toContain('role');
  }
  // composerCapsules / botMode 无任何 thinking 写面（会话手选走 WS setSessionThinking）。
  const cc = read(path.join('js', 'composerCapsules.js'));
  expect(cc).not.toContain('/api/agents/');
  const bm = read(path.join('js', 'botMode.js'));
  expect(bm).not.toContain('/thinking`');
});

test('R3. Bot 页只留子智能体思考一格（主会话思考行已退役）+ 写路守卫保留', () => {
  const src = read(path.join('js', 'botMode.js'));
  // 单点构建器 + 两表单各自播种（此后只服务子智能体思考）。
  expect(src).toContain('function buildBotThinkingSelect(');
  const createAt = src.indexOf('function openBotFormModal(');
  const editAt = src.indexOf('export function openBotProfileModal(');
  expect(createAt).toBeGreaterThan(-1);
  expect(editAt).toBeGreaterThan(createAt);
  const createBlock = src.slice(createAt, editAt);
  const editBlock = src.slice(editAt);
  // 作者令 2026-12-14「Bot 资料页只调整子智能体的模型」：创建页只剩子智能体思考一格
  // （默认「跟随默认」），主会话思考 Select/行/写键在面内零出现。
  expect(createBlock).not.toContain('mainThinkingSelect');
  expect(createBlock).not.toContain('mainThinkingRow');
  expect(createBlock).not.toContain("t('bot.mainThinking')");
  expect(createBlock).toContain('const subagentThinkingSelect = buildBotThinkingSelect(null)');
  expect(createBlock).not.toContain('mainThinking:');
  expect(createBlock).toContain('subagentThinking: botThinkingValueToWire(subagentThinkingSelect.value)');
  // 编辑页：从 BotRecord 播种子智能体思考 + 保存写回；主会话思考面内零出现。
  expect(editBlock).not.toContain('mainThinkingSelect');
  expect(editBlock).not.toContain('mainThinkingRow');
  expect(editBlock).not.toContain("t('bot.mainThinking')");
  expect(editBlock).toContain('buildBotThinkingSelect(currentBot.subagentThinking)');
  expect(editBlock).not.toContain('mainThinking:');
  expect(editBlock).toContain('subagentThinking: botThinkingValueToWire(subagentThinkingSelect.value)');
  // 编辑保存不带 mainThinking 键 ⇒ updateBot 的 undefined 守卫保留存量值（铁律：
  // 已有配置值不能丢）——API 双通道参数原样保留。
  expect(src).toContain('if (mainThinking !== undefined) payload.mainThinking = mainThinking;');
  expect(src).toContain('payload.subagentThinking = subagentThinking');
  // helpers 双向转换保留。
  expect(src).toContain('function botThinkingWireToValue(');
  expect(src).toContain('function botThinkingValueToWire(');
  // 作者令 2026-12-14：两表单思考行的说明 hint 已去（控件保留）。
  expect(src).not.toContain('mainThinkingHint');
  expect(src).not.toContain('subagentThinkingHint');
});

test('R4. 浮层单点实现 + 口径 A（「关」禁用无字）+ 浮层内无小字说明', () => {
  const src = read(path.join('js', 'composerCapsules.js'));
  // 菜单单点：主 composer 与 ask-dock 共用 buildThinkMenuInto（无第二份行循环）。
  expect(src).toContain('function buildThinkMenuInto(');
  expect(src).toMatch(/function renderThinkMenu\(\) \{\s*\n\s*if \(!thinkMenuEl\) return;\s*\n\s*buildThinkMenuInto\(thinkMenuEl/);
  expect(src).toContain('buildThinkMenuInto(thinkMenu, sid)');
  // 无第二份档位行循环：EFFORT_OPTIONS 的行循环在文件内恰好出现一次（单点实现）。
  const loopMatches = [...src.matchAll(/for \(const effort of EFFORT_OPTIONS\)/g)];
  expect(loopMatches).toHaveLength(1);
  // 作者令 2026-12-14：浮层内无小字说明——菜单行只有档位名（menuRow 只给
  // ref/text/current 三参，无 mark/sub/tooltip），小字标注函数已删。
  const rowAt = src.indexOf('function thinkMenuRow(');
  expect(rowAt).toBeGreaterThan(-1);
  const rowBlock = src.slice(rowAt, rowAt + 900);
  expect(rowBlock).toContain('menuRow({ ref: effort, text: label, current:');
  expect(rowBlock).not.toContain('mark:');
  expect(rowBlock).not.toContain('sub:');
  expect(rowBlock).not.toContain('title');
  expect(src).not.toContain('function thinkTierNote(');
  expect(src).not.toContain('function offWireLabel(');
  expect(rowBlock).not.toContain('t(\'thinking.');
  // 口径 A 保留：不可关模型 off 行禁用（disabled + restricted + aria-disabled），
  // 但不写「不可关」——禁用态语言与模型菜单 restricted 同款。
  expect(rowBlock).toContain('offBlocked');
  expect(rowBlock).toContain('row.disabled = true');
  expect(rowBlock).toContain("row.classList.add('restricted')");
  expect(rowBlock).toContain("row.setAttribute('aria-disabled', 'true')");
  // 能力数据 = 只读投影（GET），唯一消费面 = off 禁用判定；无写路。
  expect(src).toContain('/api/models/thinking-caps');
  // 弹层宽度照基线 b2bda4f6b：主 composer 180/140、ask-dock 200/132。
  expect(src).toContain('placePopover(thinkMenuEl, thinkChipEl, { maxWidth: 180, minWidth: 140, align: \'center\' })');
  expect(src).toContain('placePopover(thinkMenu, thinkChip, { maxWidth: 200, minWidth: 132, align: \'center\' })');
});

test('R5. 阶段 2 双语键齐全；小字标注键已退役', () => {
  const keys = [
    'thinking.slotFollow',
    'thinking.followDefault',
    'thinking.tempTitle',
    'bot.subagentThinking',
  ];
  // 作者令 2026-12-14：小字说明一律去——标注键随其 UI 面退役，两份 locale 均不得存在。
  // tempModelFollow(FollowsEmpty) 随作者 10:15 令（temp 模型可配、去灰色跟随格）退役。
  // bot.mainThinking 随「Bot 资料页只调整子智能体的模型」（主会话思考行退役）退休——
  // 主会话思考入口 = 设置 → 模型配置 →「Bot 默认模型」行的思考强度格。
  const retired = [
    'thinking.capUnverified',
    'thinking.capKnob',
    'thinking.capMapped',
    'thinking.offBlockedMark',
    'thinking.wireNote',
    'thinking.mappedNote',
    'thinking.tempInfo',
    'thinking.tempModelFollow',
    'thinking.tempModelFollowsEmpty',
    'bot.mainThinking',
    'bot.mainThinkingHint',
    'bot.subagentThinkingHint',
  ];
  for (const f of ['js/locales/zh-CN.js', 'js/locales/en.js']) {
    const src = read(f);
    for (const key of keys) {
      expect(src).toContain(`'${key}':`);
    }
    for (const key of retired) {
      expect(src).not.toContain(`'${key}':`);
    }
  }
  // 源级反查：退役键在全部 web js 中零消费（防死键回流）。
  for (const key of retired) {
    for (const f of ['js/composerCapsules.js', 'js/modelPanel.js', 'js/botMode.js']) {
      expect(read(f)).not.toContain(`t('${key}'`);
    }
  }
});
