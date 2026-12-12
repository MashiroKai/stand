#!/usr/bin/env node
// kill-gate 静态门禁（kill-gate 变更 P1，2026-12-12；design §2.2 L-2/L-3、作者裁定 O-2）。
//
// 守什么（每一项都对应一条不会自己复发的失效形态）：
//   V1 清单可读 + 结构完整（新增杀法必须登记，否则无从检查）。
//   V2 `KillPermit.Action` 枚举成员与 openspec/kill-gate-primitives.json 的 actions **逐字相等**
//      （多一个/少一个都红）——「每个原语在 ADT 里有对应 case」的双向断言。
//   V3 `KillPermit.Cause` 枚举成员与 lifecycleCauses 逐字相等（封闭枚举，作者 2026-12-12 写死）。
//   V4 原语调用点**文件清单是棘轮**：清单内符号出现在 allowedCallers 之外的文件 ⇒ 红
//      （新的杀法/新的调用面必须显式登记并写理由）。
//   V5 构造类原语（`AgentCommand.Stop` / `AgentEvent.Cancelled` / `LlmFailed`）的实参必须
//      带票：顶层实参数达到位（防有人把票参数补默认值、悄悄退回「忘取票」形态）。
//   V6 `lifecycle(...)` 只准出现在非检测器文件（`detectorFiles` 里出现即红），且 cause 实参
//      必须是 `Cause.<成员>` 形态（字符串字面量/其它类型即红）。
//   V7 票据签发单点：`KillPermit.judge(` 只准在 KillGate.scala；`PermitImpl(`（私有构造器）只准
//      在 KillPermit.scala——包外 `new Permit` 编译不过之外，再挡一层「核心直接伪造判官票」。
//
// 为什么是源码扫描而不是纯类型检查：编译器能保证「有票」，保证不了「票是哪一种、谁发的」；
// 本仓先例 = scripts/check-permission-gate.mjs / check-subagent-primitive-visibility.mjs。
//
// Usage:
//   node scripts/check-kill-gate.mjs                 # 门禁（CI / 本地；self-test 见 scripts/tests/）
//   node scripts/check-kill-gate.mjs --root <dir>    # 以 fixture 树为根（负控测试用）
// Exit codes: 0 = 通过；1 = 违规；2 = 配置错误。

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const args = process.argv.slice(2);
const rootIdx = args.indexOf('--root');
const root = rootIdx >= 0 ? args[rootIdx + 1] : join(import.meta.dirname, '..');

const PRIMITIVES_JSON = join(root, 'openspec', 'kill-gate-primitives.json');
const MAIN = 'src/main/scala';

const failures = [];
const oks = [];
const ok = (m) => oks.push(m);
const bad = (m) => failures.push(m);

function readOrNull(p) {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (name.endsWith('.scala')) out.push(p);
  }
  return out;
}

const rel = (p) => relative(root, p).split(sep).join('/');

// ── 剥注释与字符串（保留换行；`${...}` 插值里是代码，但本门禁只看符号与实参形态，
//    插值被保留成普通文本不会产生假阳性：符号名不会在插值里带括号）。 ──
function strip(src) {
  let out = '';
  let i = 0;
  let mode = 'code'; // code | line | block | str | chr
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && d === '/') {
        mode = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '/' && d === '*') {
        mode = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '"') {
        // 三引号
        if (src.slice(i, i + 3) === '"""') {
          mode = 'str';
          out += '"""';
          i += 3;
          continue;
        }
        mode = 'str';
        out += c;
        i += 1;
        continue;
      }
      if (c === "'") {
        mode = 'chr';
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (mode === 'line') {
      if (c === '\n') {
        mode = 'code';
        out += '\n';
      } else out += ' ';
      i += 1;
      continue;
    }
    if (mode === 'block') {
      if (c === '*' && d === '/') {
        mode = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (mode === 'str') {
      if (src.slice(i, i + 3) === '"""') {
        mode = 'code';
        out += '"""';
        i += 3;
        continue;
      }
      if (c === '\\') {
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '"') {
        mode = 'code';
        out += '"';
        i += 1;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (mode === 'chr') {
      if (c === '\\') {
        out += '  ';
        i += 2;
        continue;
      }
      if (c === "'") {
        mode = 'code';
        out += "'";
        i += 1;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
  }
  return out;
}

// ── 顶层实参切分（剥串后文本；返回 null = 括号不配对） ──
function topLevelArgs(src, openIdx) {
  let depth = 0;
  let cur = '';
  const out = [];
  for (let i = openIdx; i < src.length; i += 1) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    if (c === ')' || c === ']' || c === '}') {
      depth -= 1;
      if (depth === 0) {
        out.push(cur);
        return out;
      }
    }
    if (depth === 1 && c === ',') {
      out.push(cur);
      cur = '';
      continue;
    }
    if (depth >= 1 && !(i === openIdx)) cur += c;
  }
  return null;
}

function linePrefix(src, idx) {
  const start = src.lastIndexOf('\n', idx) + 1;
  return src.slice(start, idx);
}

const json = existsSync(PRIMITIVES_JSON) ? JSON.parse(readOrNull(PRIMITIVES_JSON) || 'null') : null;
if (!json || typeof json !== 'object') {
  console.log('[kill-gate] configuration error: cannot read openspec/kill-gate-primitives.json');
  process.exit(2);
}
for (const k of ['actions', 'lifecycleCauses', 'lifecycleAllowedFiles', 'detectorFiles', 'primitives']) {
  if (!Array.isArray(json[k])) {
    console.log(`[kill-gate] configuration error: missing array '${k}' in kill-gate-primitives.json`);
    process.exit(2);
  }
}
ok(`V1 primitives manifest readable (${json.primitives.length} primitive(s), ${json.actions.length} action(s))`);

const files = walk(join(root, MAIN)).map((p) => ({ path: p, rel: rel(p), text: strip(readOrNull(p) || '') }));

// ── V2/V3 枚举逐字相等 ──
function enumMembers(src, name) {
  const m = new RegExp(`enum\\s+${name}\\s*:?\\s*\\n`).exec(src);
  if (!m) return null;
  const start = m.index + m[0].length;
  const body = src.slice(start);
  const members = [];
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (t === '' && members.length === 0) continue;
    const mm = /^case\s+([A-Za-z][A-Za-z0-9_]*)\s*(?:,|\/\/|$)/.exec(t);
    if (mm) members.push(mm[1]);
    else if (members.length > 0) break;
  }
  return members.sort();
}

const permitFile = files.find((f) => f.rel === (json.permitSourceFile || ''));
if (!permitFile) bad(`V2 permit source file missing: ${json.permitSourceFile}`);
else {
  const actions = enumMembers(permitFile.text, 'Action');
  const wanted = [...json.actions].sort();
  if (!actions) bad('V2 cannot locate `enum Action` in the permit source file');
  else if (JSON.stringify(actions) !== JSON.stringify(wanted))
    bad(`V2 Action enum must equal the manifest exactly. enum=${JSON.stringify(actions)} manifest=${JSON.stringify(wanted)}`);
  else ok(`V2 Action enum equals the manifest exactly (${actions.length} actions)`);

  const causes = enumMembers(permitFile.text, 'Cause');
  const wantedCauses = [...json.lifecycleCauses].sort();
  if (!causes) bad('V3 cannot locate `enum Cause` in the permit source file');
  else if (JSON.stringify(causes) !== JSON.stringify(wantedCauses))
    bad(
      `V3 Cause enum must equal lifecycleCauses exactly (closed enum). enum=${JSON.stringify(causes)} manifest=${JSON.stringify(wantedCauses)}`
    );
  else ok(`V3 Cause enum equals the closed manifest set (${causes.length} causes)`);
}

// ── V4 原语文件棘轮 + V5 构造实参带票 ──
const isPatternOrDef = (src, idx) => {
  const prefix = linePrefix(src, idx);
  return /\b(case|def|class)\s+[\w.]*$/.test(prefix) || /\b(case)\b[^=]*$/.test(prefix);
};

for (const prim of json.primitives) {
  const allowed = new Set(prim.allowedCallers || []);
  const hits = [];
  for (const f of files) {
    let idx = 0;
    for (;;) {
      const at = f.text.indexOf(`${prim.symbol}(`, idx);
      if (at < 0) break;
      idx = at + 1;
      if (isPatternOrDef(f.text, at)) continue;
      // 排除更长标识符的后缀匹配（如 eventsOnLlmFailed 里的 LlmFailed）
      const before = f.text[at - 1];
      if (before && /[A-Za-z0-9_]/.test(before)) continue;
      hits.push({ file: f, at });
    }
  }
  const outside = [...new Set(hits.filter((h) => !allowed.has(h.file.rel)).map((h) => h.file.rel))].sort();
  if (outside.length === 0) ok(`V4 ${prim.symbol}: every call site is in a registered file (${allowed.size} registered)`);
  else
    bad(
      `V4 ${prim.symbol}: unregistered call site file(s) ${outside.join(', ')} — register them in ` +
        `openspec/kill-gate-primitives.json (allowedCallers) with a reason`
    );

  if (prim.kind !== 'constructor') continue;
  for (const h of hits) {
    const args = topLevelArgs(h.file.text, h.at + prim.symbol.length);
    if (!args) {
      bad(`V5 ${prim.symbol}: unbalanced parentheses at ${h.file.rel}:${h.at}`);
      continue;
    }
    if ((prim.arityExemptFiles || []).includes(h.file.rel)) continue;
    if (Array.isArray(prim.permitArgs)) {
      if (!prim.permitArgs.includes(args.length))
        bad(
          `V5 ${prim.symbol} at ${h.file.rel}: expected one of ${JSON.stringify(prim.permitArgs)} arguments ` +
            `(the last one is the permit), got ${args.length} — a permit argument must never be defaulted away`
        );
    } else if (typeof prim.permitArg === 'number') {
      if (args.length !== prim.permitArg)
        bad(
          `V5 ${prim.symbol} at ${h.file.rel}: expected ${prim.permitArg} arguments (the last one is the permit), ` +
            `got ${args.length} — a permit argument must never be defaulted away`
        );
    } else if (!args.some((a) => /permit|Permit/.test(a)) && !/LlmFailed/.test(prim.symbol)) {
      bad(`V5 ${prim.symbol} at ${h.file.rel}: no permit argument found in ${JSON.stringify(args)}`);
    }
    // 票必须在场：单实参形态（延迟取消 `Stop(permit)`）与双实参形态都必须有一个实参
    // 是「票表达式」——否则 `Stop("reason")` 这种少传票的写法在语法上仍有 1 个实参，
    // 只靠个数会漏过（正是本门禁要挡的形态）。
    const PERMIT_EXPR = /(Permit|retiredTeardown|parentDeleted|dispatcherFinished|detectorKill|TestPermit|KillPermit\.(human|lifecycle|judge|detector)\()/;
    // `LlmFailed` 有独立口径（末位必须是 None/Some(...)）：供应商失败腿显式 `None` 是
    // **合法决定**（不是杀），故不走「必须有票表达式」这条通用规则。
    if (!/LlmFailed/.test(prim.symbol) && !args.some((a) => PERMIT_EXPR.test(a)))
      bad(
        `V5 ${prim.symbol} at ${h.file.rel}: no permit expression among the arguments ` +
          `${JSON.stringify(args.map((a) => a.trim()))} — take one from KillPermit / KillGate first`
      );
    if (/LlmFailed/.test(prim.symbol)) {
      const last = args[args.length - 1] || '';
      if (!/^\s*(None|Some\()/.test(last))
        bad(`V5 LlmFailed at ${h.file.rel}: the last argument must be a permit decision (None / Some(...)), got '${last.trim()}'`);
    }
  }
}

// ── V6 lifecycle 来源与形态 ──
const lifecycleCallRe = /KillPermit\.lifecycle\s*\(|(?<![\w.])lifecycle\s*\(/g;
for (const f of files) {
  const text = f.text;
  let m;
  lifecycleCallRe.lastIndex = 0;
  while ((m = lifecycleCallRe.exec(text)) !== null) {
    const prefix = linePrefix(text, m.index);
    if (/\b(def|case)\b[^=]*$/.test(prefix)) continue;
    if (!(json.lifecycleAllowedFiles || []).includes(f.rel))
      bad(`V6 ${f.rel}: lifecycle(...) is not allowed here — add the file to lifecycleAllowedFiles with a reason`);
    const args = topLevelArgs(text, m.index + m[0].length - 1);
    const causeArg = args && args[1] ? args[1].trim() : '';
    if (!/^Cause\.[A-Za-z]+$/.test(causeArg) && !/^[A-Za-z]+\.Cause\.[A-Za-z]+$/.test(causeArg))
      bad(
        `V6 ${f.rel}: lifecycle cause must be ` +
          `Cause.<member> (closed enum), got '${causeArg || '(missing)'}'`
      );
  }
  if ((json.detectorFiles || []).includes(f.rel)) {
    // 检测器文件里连 lifecycle 的便捷别名也不准用（retiredTeardown/parentDeleted/dispatcherFinished）
    for (const alias of ['retiredTeardown', 'parentDeleted', 'dispatcherFinished']) {
      if (new RegExp(`\\b${alias}\\s*\\(`).test(text))
        bad(`V6 ${f.rel}: a detector file must not use the lifecycle alias ${alias}(...) — detectors sign detector permits`);
    }
  }
}

// ── V7 签发单点 ──
const judgeMint = json.judgeMintFile;
for (const f of files) {
  if (/KillPermit\.judge\s*\(/.test(f.text) && f.rel !== judgeMint)
    bad(`V7 ${f.rel}: KillPermit.judge(...) may only be called from ${judgeMint}`);
}
const implsOutside = files.filter((f) => /PermitImpl\(/.test(f.text) && f.rel !== json.permitSourceFile).map((f) => f.rel);
if (implsOutside.length > 0)
  bad(`V7 permit constructors are only mintable in ${json.permitSourceFile}; also seen in: ${implsOutside.join(', ')}`);
else ok('V7 permit minting is confined to the single source file (judge() only in KillGate.scala)');

// ── 报告 ──
if (failures.length === 0) {
  console.log(`[kill-gate] ${oks.length} checks — destructive primitives all carry a permit at a registered site  [OK]`);
  process.exit(0);
}
console.log(`[kill-gate] ${failures.length} violation(s):`);
for (const f of failures) console.log(`  ✗ ${f}`);
console.log('\n修复口径：破坏性原语只准持票调用；新调用面登记到 openspec/kill-gate-primitives.json；');
console.log('lifecycle 只给无授权人的收尾腿（cause 是封闭枚举），检测器用 detectorKill；判官票只由 KillGate 签发。');
process.exit(1);
