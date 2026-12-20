#!/usr/bin/env node
// check-resource-field-surfaces.mjs — 可见 ↔ 可编辑一致性门（residue-gates 批 2026-12-14，
// 作者 21:17 裁定「加」）。
//
// ── 为什么需要这道门（今天那处缺陷的形状）──
// Bot 资料卡撤掉「Bot 默认模型」格（05898075c）后，`PUT /api/bots/:id` 的保存 payload 不再带
// `modelRef`（tests/bot-profile-align-settings.spec.mjs 钉住），但联系面板仍把 `bot.modelRef`
// 尾段拼进联系人行副标题（当时的 contacts.js:421-424）并塞进搜索索引（:327）——**一个字段的
// 编辑入口没了，它却还在别的面上显示**。既有门禁一条都拦不住：
//   · check-profile-card-standard 只管资料卡**面上允许哪些字段**，不管字段被投影到别的面；
//   · check-js-types / check-api-routes 判类型与路由是否存在，不判字段有没有读者；
//   · tests/model-chain-slim 的 RETIRED_KEYS 只钉一个 spec 内的键名，不管渲染。
// 所以缺的不是又一条 grep，而是「字段 ↔ 编辑入口 ↔ 展示面」三者的**在册一致性**。
//
// ── 判据（对 RESOURCES 里每个资源，逐字段）──
//   A1 完整性：API 序列化器吐出的字段集 ≡ 台账字段集（新增字段不登记即红，台账里留已删
//      字段也红 —— 台账不许变成一张没人复查的历史清单）。
//   A2 可编辑：status='edit' 的字段必须有 `payloadSite`，门实读该行并要求同时出现
//      `payload` 与 `payloadKey` —— 「有编辑入口」= 控件真的进了保存 payload，不是有张表单。
//   A3 已退役：status='retired' 的字段在其展示面里**零命中**（`allow` 里登记的、逐条带理由
//      的保留位点除外）。引擎/存储层照旧读它，本门只管展示面。
//   A4 只读在册：status='readonly' 必须有理由；`shows !== false` 时该字段在展示面必须真有
//      命中（否则这条「只读在册」是在编故事，真相应是 retired）。
//
// ── 面与法 ──
// 展示面 = `surfaces` 里登记的、真正把该资源渲染成人能看见的东西的文件（Bot：联系人行 +
// 资料卡 + 新人引导卡）。扫描前先剔注释（reuse `scripts/lib/locale-entries.mjs` 的
// stripComments），所以「注释里提到这个字段」不算投影 —— 今天 contacts.js 里那两行解释
// 为什么删掉 modelRef 的注释不会把门顶红。
//
// ── 证据锚（重要，第一版踩过的坑）──
// 证据全部锚在**函数**上（payloadFn / allow.fn），不锚行号。本批干跑实测：按行号锚时
// feat/base 上 24 条读数里 22 条是行号漂移造成的误报（同一段代码换了几行），只有 2 条是真
// 缺陷（contacts.js 的 modelRef 两处投影）。函数锚还顺带把「豁免落在哪个函数里」这件事说清楚：
// allow 登记的函数必须仍在碰该字段，否则判「陈旧豁免」。
// 扩展面：好友 / 项目等资源要接这道门，就在 RESOURCES 里加一条（api 切片 + surfaces +
// 字段台账），机制不变；本批只登记 /api/bots（作者令：先做 Bot，结构上可扩展）。
//
// ── 用法 ──
//   node scripts/check-resource-field-surfaces.mjs           # exit 0 = clean；exit 1 = 违规
//   node scripts/check-resource-field-surfaces.mjs --root=<dir>

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './lib/locale-entries.mjs';

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = 'src/main/resources/web/';

/**
 * 资源台账。每条：
 *   api        = 服务端序列化器（字段集的唯一真源）
 *   surfaces   = 该资源的展示面（相对 `src/main/resources/web/`）
 *   fields     = 逐字段处置：edit（有在册编辑入口）/ readonly（展示或使用但不可编辑）/
 *                retired（编辑入口已退役 ⇒ 不得再投影）
 */
export const RESOURCES = [
  {
    name: 'bots',
    api: { file: 'src/main/scala/nebflow/core/BotStore.scala', from: 'given Encoder[BotRecord]', to: 'given Decoder[BotRecord]' },
    routes: 'src/main/scala/nebflow/gateway/BotRoutes.scala',
    surfaces: ['js/contacts.js', 'js/botMode.js', 'js/botOnboardingCard.js', 'js/botAvatar.js'],
    fields: {
      id: { status: 'readonly', reason: '身份键：会话路由 / 资料卡去重 / 行 dataset 都用它，无编辑控件（改名走 name）' },
      name: { status: 'edit', payloadKey: 'name', payloadFn: 'saveBotProfile', control: '资料卡名称输入 + 创建表单' },
      avatar: { status: 'edit', payloadKey: 'avatar', payloadFn: 'updateBot', control: '创建表单头像（像素编辑器）' },
      intro: { status: 'edit', payloadKey: 'intro', payloadFn: 'saveBotProfile', control: '资料卡简介输入 + 创建表单' },
      plugins: { status: 'edit', payloadKey: 'plugins', payloadFn: 'saveBotProfile', control: '资料卡插件复选 + 创建表单' },
      projectIds: { status: 'edit', payloadKey: 'projectIds', payloadFn: 'saveBotProfile', control: '资料卡项目绑定 + 创建表单' },
      subagentModelRef: { status: 'edit', payloadKey: 'subagentModelRef', payloadFn: 'updateBot', control: '资料卡「后台智能体默认模型」选择器（随整页保存走 PUT /api/bots/:id）' },
      subagentThinking: { status: 'edit', payloadKey: 'subagentThinking', payloadFn: 'updateBot', control: '资料卡「后台智能体思考」选择器 + 创建表单' },
      defaultExecutor: { status: 'edit', payloadKey: 'defaultExecutor', payloadFn: 'updateBot', control: '资料卡「默认执行器」下拉（只列本机已装，随整页保存走 PUT /api/bots/:id）' },
      isDefault: { status: 'readonly', reason: '默认 Bot 标记由引擎判定（不可改）：资料卡 hero 胶囊显示，删除钮对它置灰' },
      avatarUrl: { status: 'readonly', reason: '头像地址由 /api/bots/:id/avatar 上传腿写回；资料页只给「清除/替换」（走 avatarDataUrl），不直接编辑 URL' },
      sessionId: { status: 'readonly', reason: '会话键：打开 Bot 会话与置顶用它，无编辑控件（缺失时引擎按 bot-sess-<id> 兜底）' },
      createdAt: { status: 'readonly', shows: false, reason: '创建时间：只在缓存投影里原样传递（compactBotMeta），资料卡不展示' },
      updatedAt: { status: 'readonly', shows: false, reason: '更新时间：同上，只在缓存投影里原样传递' },
      group: { status: 'readonly', shows: false, reason: '群绑定块：写入口在群聊桥（GBP-SCN 系列），Bot 资料卡不投影它（只读态由引擎闸负责）' },
      pet: { status: 'readonly', reason: '动态头像声明（B1 契约）：写入口在 pet-creator 插件（PUT /api/bots/:id/pet/sheet.png + /pet/static.png）与通用 PUT /api/bots/:id 的 pet 键，本批无资料卡表单控件；展示面 = 所有 Bot 头像面（会话窗头 / 会话列表 / 群聊 / 资料卡 / 联系人 / 胶囊 / @提及 / 转发 / 用量 / 新建卡，清单见 design-language/references/frontend/dynamic-avatar-spec.md），统一经 js/botAvatar.js 唯一解析器 resolveBotAvatar 的 /api/bots/:id 读腿取 pet，不读 bots 快照；资料卡头部头像环另有 H1 宠物柔影样式标记（botMode.js markPetProfileRing，同一 /api/bots/:id 读腿；仅加样式标记类，不投影 pet 字段）；语音气泡仍不投影' },
      modelRef: {
        status: 'retired', since: '05898075c',
        reason: '「Bot 默认模型」格随资料卡精简批撤除；引擎仍读（BotIdentityResolver / AgentSessionExecution），'
          + '但 UI 侧只保留通用 PUT 通道与缓存同步，不得再投影到任何展示面',
        allow: [
          { file: 'js/botMode.js', fn: 'updateBot', reason: '通用 PUT 通道：调用方给了才带，资料卡不再给' },
          { file: 'js/botMode.js', fn: 'syncBotSessionModelState', reason: '读引擎值同步会话模型态（非展示）' },
          { file: 'js/botMode.js', fn: 'syncBotModelInCache', reason: '缓存回写比较（非展示）' },
          { file: 'js/botMode.js', fn: 'compactBotMeta', reason: '缓存投影原样传递（非展示）' },
        ],
      },
      mainThinking: {
        status: 'retired', since: '5a86425e2',
        reason: '主会话思考行随资料卡精简退役（作者令 2026-12-14）；键保留在 API 面供其它调用方，'
          + '但资料卡不再投影，也不得在别处显示',
        allow: [
          { file: 'js/botMode.js', fn: 'createBot', reason: '通用通道：调用方给了才带' },
          { file: 'js/botMode.js', fn: 'updateBot', reason: '通用通道：调用方给了才带' },
        ],
      },
      safetyMode: {
        status: 'retired', since: '权限默认模式下线批',
        reason: '权限默认模式已下线（无控件、无展示）：引擎仍读（SafetyMode.fromWire 兜底），'
          + '文案键 bot.safetyMode* 同批删除；任何面再投影它即红',
        allow: [],
      },
    },
  },
];

/** 服务端序列化器里的字段集（唯一真源）。 */
function apiFields(rootDir, api) {
  const file = join(rootDir, api.file);
  if (!existsSync(file)) return { fields: [], problem: `API 序列化器不存在：${api.file}` };
  const src = readFileSync(file, 'utf8');
  const start = src.indexOf(api.from);
  const end = api.to ? src.indexOf(api.to, start + api.from.length) : -1;
  if (start < 0 || end < 0) return { fields: [], problem: `${api.file} 里找不到序列化器切片（${api.from} … ${api.to}）` };
  const slice = src.slice(start, end);
  const fields = [...new Set([...slice.matchAll(/"([A-Za-z][A-Za-z0-9]*)"\s*->/g)].map((m) => m[1]))];
  return { fields, problem: fields.length ? null : `${api.file} 序列化器切片里没解出任何字段` };
}

/** 顶层函数切片：`<前缀> function NAME(` 起到列 0 的 `}` 止（剔注释后按行号定位）。
 *  证据锚在**函数**上而不是行号上 —— 行号在并发分支上必然漂移（本批实测：feat/base 上
 *  按行号锚的 24 条读数全是误报，全是「同一段代码换了几行」）。 */
export function functionSlice(rootDir, rel, fnName) {
  const full = join(rootDir, WEB + rel);
  if (!existsSync(full)) return null;
  const code = stripComments(readFileSync(full, 'utf8'), 'js');
  const lines = code.split('\n');
  const head = new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function\\s+${fnName}\\b|(?:const|let)\\s+${fnName}\\s*=)`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return null;
  let end = lines.length - 1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\};?\s*$/.test(lines[i])) { end = i; break; }
  }
  return { lines: lines.slice(start, end + 1), startLine: start + 1 };
}

/** 在若干个展示面里找第一个含该顶层函数的切片（编辑入口允许登记「函数名」而不锚文件）。 */
function findFunction(rootDir, files, fnName) {
  for (const rel of files) {
    const slice = functionSlice(rootDir, rel, fnName);
    if (slice) return { ...slice, rel };
  }
  return null;
}

/** 展示面里字段的命中行（剔注释后按 `.字段` 精确匹配），带所属顶层函数名。 */
function surfaceHits(rootDir, surfaces, field) {
  const hits = [];
  const re = new RegExp(`\\.${field}\\b`);
  for (const rel of surfaces) {
    const full = join(rootDir, WEB + rel);
    if (!existsSync(full)) continue;
    const code = stripComments(readFileSync(full, 'utf8'), 'js');
    const lines = code.split('\n');
    // 行 → 所属顶层函数（函数头的行号起点按出现顺序推进）
    const heads = [];
    lines.forEach((l, i) => {
      const m = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\b/.exec(l)
        || /^(?:const|let)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\(/.exec(l);
      if (m) heads.push({ fn: m[1], line: i + 1 });
    });
    lines.forEach((line, i) => {
      if (!re.test(line)) return;
      const owner = heads.filter((h) => h.line <= i + 1).pop();
      hits.push({ rel, line: i + 1, fn: owner ? owner.fn : null, text: line.trim() });
    });
  }
  return hits;
}

/** 展示面清单本身必须存在（删了文件却没改台账 = 台账在撒谎）。 */
function surfaceProblems(rootDir, surfaces) {
  return surfaces.filter((rel) => !existsSync(join(rootDir, WEB + rel)))
    .map((rel) => `展示面登记的文件不存在：${WEB}${rel}`);
}

/**
 * 资源字段台账审计。
 * @param {string} rootDir 仓库根
 */
export function runResourceFieldAudit(rootDir = DEFAULT_ROOT, resources = RESOURCES) {
  const errors = [];
  let checkedFields = 0;
  for (const res of resources) {
    const { fields, problem } = apiFields(rootDir, res.api);
    if (problem) { errors.push(`[${res.name}] ${problem}`); continue; }
    errors.push(...surfaceProblems(rootDir, res.surfaces).map((p) => `[${res.name}] ${p}`));

    const declared = Object.keys(res.fields);
    for (const field of fields) {
      if (!declared.includes(field)) {
        errors.push(`[${res.name}] 字段 "${field}" 在 ${res.api.file} 里有出键，但台账没登记`
          + '（每个被前端渲染的字段都要么有在册编辑入口，要么带理由进只读/退役清单）');
      }
    }
    for (const field of declared) {
      if (!fields.includes(field)) {
        errors.push(`[${res.name}] 台账字段 "${field}" 已不在 ${res.api.file} 的序列化器里 —— 删掉这条台账`);
      }
    }

    for (const [field, spec] of Object.entries(res.fields)) {
      checkedFields += 1;
      const hits = surfaceHits(rootDir, res.surfaces, field);
      if (spec.status === 'edit') {
        const slice = spec.payloadFn ? findFunction(rootDir, spec.editFile ? [spec.editFile] : res.surfaces, spec.payloadFn) : null;
        if (!spec.payloadKey || !spec.payloadFn || !slice) {
          errors.push(`[${res.name}.${field}] edit 缺 payloadFn/payloadKey 证据，或该函数在展示面里不存在：`
            + `${spec.payloadFn || '(未登记)'}`);
          continue;
        }
        const ok = slice.lines.some((l) => /payload/.test(l) && l.includes(spec.payloadKey));
        if (!ok) {
          errors.push(`[${res.name}.${field}] 保存 payload 证据失效：${spec.payloadFn}() 里不再有同时含 `
            + `"payload" 与 "${spec.payloadKey}" 的行（编辑入口没进保存链 = 改了不落盘）`);
        }
      } else if (spec.status === 'retired') {
        const allowedFns = new Set();
        for (const a of spec.allow || []) {
          const slice = functionSlice(rootDir, a.file, a.fn);
          if (!a.reason || !slice) {
            errors.push(`[${res.name}.${field}] allow 条目缺理由，或登记的函数不存在：${a.file} ${a.fn}`);
            continue;
          }
          if (!slice.lines.some((l) => new RegExp(`\\.${field}\\b`).test(l))) {
            errors.push(`[${res.name}.${field}] allow 登记的 ${a.fn}() 已不再碰该字段 —— 陈旧豁免，删掉它`);
            continue;
          }
          allowedFns.add(`${a.file}|${a.fn}`);
        }
        for (const hit of hits) {
          if (hit.fn && allowedFns.has(`${hit.rel}|${hit.fn}`)) continue;
          errors.push(`[${res.name}.${field}] 已退役字段仍在展示面被读：${WEB}${hit.rel}:${hit.line}`
            + `${hit.fn ? `（${hit.fn}() 内）` : ''}`
            + ` —— 退役自 ${spec.since}：编辑入口没了就不该再显示；要么删掉这处投影，`
            + '要么在台账 allow 里按函数带理由登记');
        }
      } else if (spec.status === 'readonly') {
        if (!spec.reason) errors.push(`[${res.name}.${field}] readonly 必须写明理由`);
        if (spec.shows !== false && hits.length === 0) {
          errors.push(`[${res.name}.${field}] 只读在册但展示面零命中 —— 它其实是 retired（改成 retired）`
            + '或 shows:false（显式声明不投影）');
        }
      } else {
        errors.push(`[${res.name}.${field}] 未知 status "${spec.status}"（只允许 edit / readonly / retired）`);
      }
    }
  }
  return { ok: errors.length === 0, errors, resources: resources.length, fields: checkedFields };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootArg = process.argv.find((a) => a.startsWith('--root='));
  const rootDir = rootArg ? resolve(rootArg.slice('--root='.length)) : DEFAULT_ROOT;
  const res = runResourceFieldAudit(rootDir);
  if (!res.ok) {
    console.error(`[resource-field-surfaces] FAIL (${res.errors.length} issue(s)):`);
    for (const err of res.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`[resource-field-surfaces] OK (${res.resources} resource(s), ${res.fields} field(s) governed, 0 violations)`);
}
