#!/usr/bin/env node
// check-dead-copy-keys.mjs — 死文案键门（residue-gates 批 2026-12-14，作者 21:17 裁定「加」）
//
// ── 为什么需要这道门 ──
// 撤掉一个入口只删控件，不删它用的文案键 ⇒ 键留在 zh-CN.js / en.js 里永远不会显示，
// 也永远不会被任何门禁发现（check-copy-budget 只管长度、verify-i18n-sweep 只比
// zh/en 对称性，两条都不问「这个键还有没有消费者」）。这一类残留只能靠消费面反查。
//
// ── 判据 ──
// locale 键（zh-CN.js ∪ en.js，两文件并集）若满足全部三条即判失败：
//   ① 在 locales 之外的**被追踪代码文件**里精确引用计数 = 0
//   ② 不落在下面 DYNAMIC_KEYS 的任一动态拼装前缀里（每条带理由 + 活的证据位点）
//   ③ 不在 LOCALES 自己的注释/值里自引用（本门只扫非 locale 文件，天然满足）
//
// 「精确引用」= 代码里出现该键名本身（作为一个完整 token，前后不接标识符字符）：
//   t('ns.key') / `ns.key` / data-i18n="ns.key" / en['ns.key'] 全部算命中；
//   'ns.key' + x 的左侧字面量算**前缀**（见 DYNAMIC_KEYS），不算键。
// 注释里的引用也算命中 —— 这条门故意偏宽松：它要拦的是「一个消费者都没有」的键，
// 不是「写法不够漂亮」的键。宁可漏一个，不可误报一批（误报会让门被关掉）。
//
// ── 动态拼装白名单（能少则少，逐条带理由与位点）──
// 每条 { prefix, file, reason }：`file` 是**当前树上还在的**拼装文件，门会实读它并要求
// ①还是键消费文件（含 t(/contentText(）②还含该前缀 —— 文件搬家/删除/改写即判红，防止
// 白名单变成一张没人复查的免死金牌（同 check-legacy-domain / check-outbound-net 的棘轮口径）。
// 刻意**不锚行号**：行号在并发分支上必然漂移。本批实测（干跑 feat/base、feat/base-train、
// 5b1a2456 三棵树）：按行号锚时 feat/base-train 有 3 条「位点失效」全是误报（同一段代码换了
// 几行就整片转红），门一旦这样误报就会被关掉 —— 宁可锚粗一点，也不许错。
// 白名单只许写「键名在运行时才拼出尾段」的前缀，不许为了过门把整段键名空间加白。
//
// ── 用法 ──
//   node scripts/check-dead-copy-keys.mjs            # exit 0 = clean；exit 1 = 有零消费键
//   node scripts/check-dead-copy-keys.mjs --report   # 只报告不失败（量误报/存量盘点用）
//   node scripts/check-dead-copy-keys.mjs --root=<dir> [--report]

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLocales } from './lib/locale-entries.mjs';

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const LOCALE_DIR = 'src/main/resources/web/js/locales';
const LOCALE_NAMES = ['zh-CN.js', 'en.js'];
// 第三方 vendor 与 locales 自身不进消费面：前者不是本仓代码，后者是文案的定义处。
const EXCLUDE = [/^src\/main\/resources\/web\/js\/locales\//, /^src\/main\/resources\/web\/vendor\//];
// 代码文件 = 可能持有键名的文本面（含 HTML 的 data-i18n 与 Scala 下发的 i18nKey）。
const CODE = /\.(js|mjs|cjs|ts|tsx|jsx|html|htm|scala|java|py|sh|css|json|yml|yaml|scss)$/;

/**
 * 动态拼装白名单。每条都指向一个**当前还在**的拼装位点：
 * 键名 = prefix + 运行时尾段（枚举值 / 引擎下发值 / 数据驱动 id）。
 */
export const DYNAMIC_KEYS = [
  { prefix: 'askUser.attUnavailable_', file: 'src/main/resources/web/js/chat.js',
    reason: '附件上传失败原因：尾段 = 上传错误码（reason || network）' },
  { prefix: 'bg.health.', file: 'src/main/resources/web/js/main.js',
    reason: '后台健康点 title：尾段 = 引擎下发的 health 枚举' },
  { prefix: 'bypass.title.', file: 'src/main/resources/web/js/main.js',
    tails: ['confirm-edits', 'auto-edits', 'auto-all'],
    reason: '权限模式标题：尾段 = SAFETY_MODES 三档，闭集已枚举' },
  { prefix: 'composer.think.level.', file: 'src/main/resources/web/js/composerCapsules.js',
    tails: ['minimal', 'low', 'medium', 'high', 'max'],
    reason: '思考档位标签：尾段 = EFFORT_LADDER 枚举，闭集已枚举' },
  { prefix: 'content.', file: 'src/main/resources/web/js/contentI18n.js',
    reason: '内置内容展示名/描述：键 = content.<kind>.<seed id>.<field>，id 来自 seed 清单' },
  { prefix: 'epub.theme.', file: 'src/main/resources/web/js/viewers/readerChrome.js',
    reason: '阅读器主题名：尾段 = 主题枚举' },
  { prefix: 'fleet.branch.', file: 'src/main/resources/web/js/fleetUpdate.js',
    reason: '舰队更新分支态词：尾段 = 分支枚举' },
  { prefix: 'fleet.failure.', file: 'src/main/resources/web/js/fleetUpdate.js', expect: "t(failureKey + '.advice')",
    reason: '失败建议句：t(failureKey + ".advice")，failureKey 本身 = fleet.failure.<code>' },
  { prefix: 'fleet.job.', file: 'src/main/resources/web/js/fleetUpdate.js',
    reason: '舰队作业态词：尾段 = 作业状态枚举（statusKey 走同一族）' },
  { prefix: 'flowmap.chain.cancel.st.', file: 'src/main/resources/web/js/flowMapTab.js',
    reason: '取消态计数：尾段 = 取消原因枚举' },
  { prefix: 'flowmap.flag.', file: 'src/main/resources/web/js/fmNodeCard.js',
    reason: '节点旗标词：尾段 = flag 枚举' },
  { prefix: 'flowmap.loopPhase.', file: 'src/main/resources/web/js/flowMapArchive.js',
    reason: '回路阶段词：尾段 = verify|worker 二档' },
  { prefix: 'mailDelivery.', file: 'src/main/resources/web/js/chat/injectedRows.js',
    reason: '邮件投递徽标（body 与 Title 两腿）：尾段 = 投递状态枚举' },
  { prefix: 'memory.', file: 'src/main/resources/web/js/i18n.js',
    reason: '记忆页签标题：尾段 = 静态 HTML 的 data-scope 值' },
  { prefix: 'modelRules.mode.', file: 'src/main/resources/web/js/modelPanel.js',
    reason: '规则态模式钮：尾段 = 规则 mode 枚举' },
  { prefix: 'perm.detail.write.action.', file: 'src/main/resources/web/js/chat.js',
    reason: '权限卡写入动作名：尾段 = actionKey 枚举' },
  { prefix: 'profile.sync.', file: 'src/main/resources/web/js/profileFace.js',
    reason: '同步态徽标：尾段 = syncStateKey(state) 归一后的枚举' },
  { prefix: 'project.', file: 'src/main/resources/web/js/projectWorkspaces.js',
    reason: '工作区阶段词：t(basic[phase] ? project.<phase> : project.mergePhase.<phase>)' },
  { prefix: 'project.mergePhase.', file: 'src/main/resources/web/js/projectWorkspaces.js',
    reason: '合并阶段词：尾段 = 引擎 mergePhase 枚举' },
  { prefix: 'provider.', file: 'src/main/resources/web/js/sidebar/providersUi.js',
    reason: '服务商提示行：hint 由后端服务商定义下发，以 provider. 开头即按键名解析' },
  { prefix: 'reader.anno.', file: 'src/main/resources/web/js/viewers/annotations.js',
    reason: '阅读器标注钮：尾段 = 标注类别枚举' },
  { prefix: 'recording.capability.', file: 'src/main/resources/web/js/recording/recordingApiCore.js',
    tails: ['diarization', 'timestamps', 'terms', 'voiceprint'],
    reason: '能力名标签：capabilityLabelKey() 拼 recording.capability.<key>，key 取自冻结枚举 RECORDING_CAPABILITY_KEYS' },
  { prefix: 'recording.status.', file: 'src/main/resources/web/js/recording/recordingApiCore.js',
    tails: ['queued', 'submitting', 'running', 'completed', 'failed', 'cancelled'],
    reason: '录音状态标签：recordingStatusKey() 拼 recording.status.<status>，尾段 = 后端状态枚举，未知态归 queued' },
  { prefix: 'recording.vendor.', file: 'src/main/resources/web/js/recording/recordingEngineSettings.js',
    tails: ['volcano'],
    reason: '云引擎厂商标：t(`recording.vendor.${meta.value}`)，尾段 = 启用中的云协议（当前仅 volcano）' },
  { prefix: 'schedCard.repeat.', file: 'src/main/resources/web/js/scheduleCard.js',
    reason: '重复档词：尾段 = 重复规则枚举' },
  { prefix: 'settings.appearance.slot', file: 'src/main/resources/web/js/orbSettingsUI.js',
    reason: '外观槽位名：键 = settings.appearance.slot + 槽位大写（无点分隔）' },
  { prefix: 'settings.thinkingEffort.', file: 'src/main/resources/web/js/botMode.js',
    tails: ['off', 'minimal', 'low', 'medium', 'high', 'max'],
    reason: '思考档位名：尾段 = tier 枚举（EFFORT_LADDER + off），闭集已枚举' },
  { prefix: 'settings.updateStep.', file: 'src/main/resources/web/js/updateCheck.js',
    reason: '更新步骤文案：尾段 = 引擎下发的 step 枚举' },
  { prefix: 'social.', file: 'src/main/resources/web/js/socialPanel.js',
    reason: '社交渠道区域名：键 = social.<channelId>.region.<regionKey>（channelId 数据驱动）' },
  { prefix: 'social.status.', file: 'src/main/resources/web/js/socialPanel.js',
    reason: '社交渠道状态胶囊：尾段 = 状态枚举' },
  { prefix: 'subagents.status.', file: 'src/main/resources/web/js/main/bgAgents.js',
    reason: '子代理行状态词：尾段 = 行状态枚举（active 归一成 running）' },
  { prefix: 'think.', file: 'src/main/resources/web/js/chat/durationBadges.js', tailPattern: /^\d+$/,
    reason: '思考徽章字句池：pickFromPool("think.", THINKING_COUNT) ⇒ think.<序号>' },
  { prefix: 'ack.', file: 'src/main/resources/web/js/chat/durationBadges.js', tailPattern: /^\d+$/,
    reason: '零 report 回合回执池：pickFromPool("ack.", ACK_COUNT) ⇒ ack.<序号>' },
  { prefix: 'time.weekday.', file: 'src/main/resources/web/js/timeFormat.js',
    reason: '星期词：尾段 = WEEKDAY_KEY 枚举' },
  { prefix: 'timewheel.', file: 'src/main/resources/web/js/timeWheel.js',
    reason: '时间轮词：尾段 = 月/星期数组下标词表' },
  { prefix: 'tool.', file: 'src/main/resources/web/js/utils.js',
    reason: '工具显示名：尾段 = 后端工具注册表名（开集，前端无法枚举）' },
  { prefix: 'usage.cat.', file: 'src/main/resources/web/js/usageDashboard.js',
    reason: '用量分类名：尾段 = 分类枚举' },
  { prefix: 'usage.dim.', file: 'src/main/resources/web/js/usageDashboard.js',
    reason: '用量维度名：尾段 = 维度枚举' },
  { prefix: 'usage.heatDim.', file: 'src/main/resources/web/js/usageDashboard.js',
    reason: '热力图维度名：尾段 = 维度枚举' },
  { prefix: 'usage.stats.', file: 'src/main/resources/web/js/usageDashboard.js',
    reason: '统计口径词：尾段 = 指标枚举' },
];

/** git 追踪文件清单；非 git 目录（自测夹具）回落为文件系统遍历。 */
export function listCorpusFiles(rootDir) {
  try {
    // 只有「目录本身就是 git 工作树根」才用 ls-files：干跑树常见于被解到某个仓的
    // 子目录里，git 会向上认父仓（返回 0 条，甚至等父仓的 index.lock）⇒ 判据必须比对
    // toplevel，不是「命令能不能跑」。
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: rootDir, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 })
      .toString().trim();
    const same = (a, b) => a.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === b.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (top && same(top, resolve(rootDir))) {
      const files = execFileSync('git', ['ls-files', '-z'], { cwd: rootDir, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000 })
        .toString().split('\0').filter(Boolean);
      if (files.length) return files;
    }
  } catch { /* 非 git 目录 / git 超时（并发合并持锁）：回落遍历，门不许被 git 卡死 */ }
  const acc = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else acc.push(relative(rootDir, full).replace(/\\/g, '/'));
    }
  };
  walk(rootDir);
  return acc;
}

/**
 * 键名 token 面：`all` = 全部被追踪代码；`product` = 仅 `src/main`（产品面）。
 * token 化（按非 `[A-Za-z0-9_.-]` 切分）而不是字符串字面量解析：注释里的键名也算命中
 * （本门宁可漏不可误报），且不受正则字面量/模板嵌套干扰。
 */
function buildReferenceIndex(rootDir) {
  const all = new Set();
  const product = new Set();
  for (const file of listCorpusFiles(rootDir)) {
    if (EXCLUDE.some((re) => re.test(file)) || !CODE.test(file)) continue;
    let buf;
    try { buf = readFileSync(join(rootDir, file)); } catch { continue; }
    if (buf.includes(0)) continue; // 二进制不扫
    const isProduct = file.startsWith('src/main/');
    for (const m of buf.toString('utf8').matchAll(/[A-Za-z0-9_][A-Za-z0-9_.-]{2,}/g)) {
      const token = m[0].replace(/\.+$/, '');
      all.add(token);
      if (isProduct) product.add(token);
    }
  }
  return { all, product };
}

/**
 * 读 locale 键（zh ∪ en，两个文件并集 —— 单侧遗留同样算残留）：
 * 判定面复用 `scripts/lib/locale-entries.mjs`（与 check-copy-budget / check-self-explaining
 * 同一份 `'key': 'value'` 解析口径，不在这里再发明一套），行号顺带留作证据。
 */
function readLocaleKeys(rootDir) {
  const keys = new Map(); // key -> { zhLine, enLine }
  const lineHints = readLocales(join(rootDir, LOCALE_DIR)).byFile;
  for (const name of LOCALE_NAMES) {
    const hint = name === 'zh-CN.js' ? 'zhLine' : 'enLine';
    for (const entry of lineHints.get(name) || []) {
      const rec = keys.get(entry.key) || {};
      rec[hint] = entry.line;
      keys.set(entry.key, rec);
    }
  }
  return keys;
}

/**
 * 白名单位点自检：登记的**文件**必须还在、必须仍是一处键消费点（含 t(/contentText(）、
 * 且必须仍出现该前缀（`expect` 可覆盖）—— 陈旧条目 = 红。
 * 为什么锚文件而不是行号：行号在并发分支上必然漂移。本批实测：按行号锚时，feat/base 上
 * 一跑就有 3 条「位点失效」全是误报（同一段代码换了几行），而锚文件后同一条代码照样能判出
 * 「这段拼装还在/不在了」这件事本身。
 */
function auditDynamicSites(rootDir, dynamicKeys) {
  const problems = [];
  for (const entry of dynamicKeys) {
    const full = join(rootDir, entry.file);
    if (!existsSync(full)) {
      problems.push(`动态白名单位置文件不存在：${entry.file}（${entry.prefix}）—— 删掉这条或改到新位点`);
      continue;
    }
    const code = readFileSync(full, 'utf8');
    if (!/\bt\(|contentText\(|dict\[|en\[/.test(code)) {
      problems.push(`动态白名单位置 ${entry.file} 已不是键消费文件（无 t(/contentText( 调用）`);
      continue;
    }
    if (!code.includes(entry.expect || entry.prefix)) {
      problems.push(`动态白名单位置 ${entry.file} 已不含 ${entry.expect || entry.prefix} —— 陈旧条目，删掉它`);
    }
  }
  return problems;
}

/**
 * 死文案键审计。
 * @param {string} rootDir 仓库根
 * @returns {Promise<{ok:boolean, dead:Array<{key:string,zhLine:number|null,enLine:number|null}>,
 *   testOnly:Array<{key:string,zhLine:number|null}>, siteProblems:string[], totals:object}>}
 */
export async function runDeadCopyKeyAudit(rootDir = DEFAULT_ROOT, options = {}) {
  const dynamicKeys = options.dynamicKeys || DYNAMIC_KEYS;
  const keys = readLocaleKeys(rootDir);
  const { all, product } = buildReferenceIndex(rootDir);
  const siteProblems = auditDynamicSites(rootDir, dynamicKeys);
  const coveredByDynamic = (key) => dynamicKeys.some((e) => {
    if (!key.startsWith(e.prefix) || key.length <= e.prefix.length) return false;
    const tail = key.slice(e.prefix.length);
    if (e.tails && !e.tails.includes(tail)) return false;   // 闭集：尾段必须被枚举
    if (e.tailPattern && !e.tailPattern.test(tail)) return false;
    return true;
  });
  const dead = [];
  const testOnly = [];
  for (const [key, lines] of keys) {
    // 判定顺序 = 动态拼装白名单 → 非 locale 代码精确引用（含 tests/scripts）→ 死键。
    // 「参考文献面含 tests/scripts」是作者判据的原文口径（非 locale 代码里精确引用计数 = 0），
    // 本批按字面执行：只有 tests/scripts 提到过的键**不算死键**、但单独列出 —— 它们是
    // 「旧断言在册 / 快照脚本」这一类，删除它们必须同步改写那些断言，属该批自己的作业面
    // （本批实测 29 个，见交付报告；其中 6 个是 #4837 已删、被 feat/base 合并带回来的）。
    if (coveredByDynamic(key)) continue;
    if (all.has(key)) {
      if (!product.has(key)) testOnly.push({ key, zhLine: lines.zhLine ?? null });
      continue;
    }
    dead.push({ key, zhLine: lines.zhLine ?? null, enLine: lines.enLine ?? null });
  }
  dead.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  testOnly.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    ok: dead.length === 0 && siteProblems.length === 0,
    dead, testOnly, siteProblems,
    totals: { localeKeys: keys.size, productPrefixes: dynamicKeys.length },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootArg = process.argv.find((a) => a.startsWith('--root='));
  const rootDir = rootArg ? resolve(rootArg.slice('--root='.length)) : DEFAULT_ROOT;
  const reportOnly = process.argv.includes('--report');
  const res = await runDeadCopyKeyAudit(rootDir);
  const lines = [];
  if (res.siteProblems.length) {
    lines.push(`✗ 动态白名单位点失效（${res.siteProblems.length}）：`);
    for (const p of res.siteProblems) lines.push(`  - ${p}`);
  }
  if (res.dead.length) {
    lines.push(`✗ 零消费文案键（${res.dead.length} / ${res.totals.localeKeys} 键）：值在任何非 locale 代码里都搜不到，`);
    lines.push('  也没有落在动态拼装白名单里 ⇒ 这是删剩的文案（作者「删就删干净」）：要么删键（zh/en 对称），');
    lines.push('  要么给出它的动态拼装位点（scripts/check-dead-copy-keys.mjs 的 DYNAMIC_KEYS，带理由）。');
    for (const d of res.dead) lines.push(`  - ${d.key}  (zh:${d.zhLine ?? '-'} en:${d.enLine ?? '-'})`);
  }
  if (res.testOnly.length) {
    lines.push(`· 另有 ${res.testOnly.length} 个键只在 tests/scripts 里被提到（旧断言在册 / 快照脚本），产品面零消费：`);
    lines.push('  它们不算本门的红（判据口径 = 非 locale 代码精确引用计数），但删键时必须同步把那些');
    lines.push('  断言改成缺席断言（防复活钉）—— 只删键不改断言 = 把红搬到 spec 里：');
    for (const d of res.testOnly) lines.push(`  · ${d.key}  (zh:${d.zhLine ?? '-'})`);
  }
  const head = res.ok
    ? `[dead-copy-keys] clean: 0 zero-consumption key(s) in ${res.totals.localeKeys} locale key(s) ` +
      `outside ${res.totals.productPrefixes} dynamic-composition prefix(es)`
    : '[dead-copy-keys] FAIL';
  if (res.ok) console.log(head);
  else console.error([head, ...lines].join('\n'));
  if (!res.ok && !reportOnly) process.exit(1);
}
