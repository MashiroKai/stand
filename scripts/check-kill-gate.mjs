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
//   V8 检测器过渡票**处数棘轮**（验收意见 C1，2026-12-12）：`detectorKill(` 的签发点逐文件登记
//      处数，实际处数不得超过登记值（只减不增；减少必须同步改清单，倒计时在 diff 里可见）。
//      —— 补死旁路探针③：已在册文件里新加一条杀腿并自签检测器票，处数超登记 ⇒ 红。
//   V9 `human` 票签发点棘轮（验收意见 C2）：同上，`human(` 只准出现在用户直接操作的入口文件，
//      处数只减不增。—— 补死旁路探针②：检测器文件里签 `human(...)` ⇒ 该文件未登记 ⇒ 红。
//   V10 killgate 导入棘轮（验收意见 C3）：`import` 行凡涉及 `killgate` 的只准出现在册文件，且
//      导入名必须在册；包外文件一律写全限定名。—— 补死旁路探针①：`import …KillPermit.judge`
//      后直接调 `judge(...)`（文本扫描只认 `KillPermit.judge(`）⇒ 导入行未登记 ⇒ 红。
//   V11 `failNode` 无票调用点**封闭清单**（验收意见 C4）：不带 `permit` 的 `failNode(` 调用必须
//      逐条在册（文件 + 所在函数 + 非杀理由），新增即红；清单里有、代码里没有 ⇒ 也红（清单必须
//      与代码逐条对齐）。—— 补死旁路探针④：经 `failNode` 新加一条不带票的杀腿。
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

const files = walk(join(root, MAIN)).map((p) => {
  const raw = readOrNull(p) || '';
  // `text` = 去注释/去字面量的形态，供「调用点/导入/实参」类判定（避免注释与字符串误命中）；
  // `raw` = 原样文本，供「事件名词表」这类**必须看见字符串字面量**的判定。
  return { path: p, rel: rel(p), text: strip(raw), raw };
});

// ── V2/V3 枚举逐字相等 ──
function enumMembers(src, name) {
  const m = new RegExp(`enum\\s+${name}\\s*:?\\s*\\n`).exec(src);
  if (!m) return null;
  const start = m.index + m[0].length;
  const body = src.slice(start);
  const members = [];
  for (const line of body.split('\n')) {
    const t = line.trim();
    // 注释行不得截断扫描（2026-12-13）：成员之间的说明性注释是常态，扫描器必须穿过它，
    // 否则「多加一行注释」就能把后面的成员从断言里藏掉。
    if (t.startsWith('//')) continue;
    // 空行/注释（`strip` 后注释可能变空行）同样不得截断扫描；遇到首个「既非 case 也非空行」
    // 的行才收工（`enum Action`/`enum Source` 这类下一段的表头即在此截断）。
    if (t === '') continue;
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
    const PERMIT_EXPR =
      /(Permit|retiredTeardown|parentDeleted|dispatcherFinished|detectorKill|TestPermit|derived\(|KillPermit\.(human|humanCommand|agent|lifecycle|judge|detector)\()/;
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
    // 认可三种写法：`Cause.<m>` / `KillPermit.Cause.<m>` / 全限定 `a.b.Cause.<m>`
    // （2026-12-13 裁定 1/3 扩枚举时补充全限定形态——不得因包名长而被迫加 import）。
    if (!/^(?:[A-Za-z_][\w.]*\.)?Cause\.[A-Za-z]+$/.test(causeArg))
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

// ── V8/V9 签票处数棘轮（检测器过渡票 + human 票）──
// 处数口径：文件中 `detectorKill(` / `human(` 的出现次数（剥注释与字符串后），逐文件与清单
// 登记值比较。只准减少：减少时同步改清单，倒计时（32 → 0）才会在 diff 里可见。
const partialTree = rootIdx >= 0;

function countSignSites(text, matchRe) {
  let n = 0;
  matchRe.lastIndex = 0;
  let m;
  while ((m = matchRe.exec(text)) !== null) {
    // 定义行（`def detectorKill(` / `def human(`）是签发口本身，不计入调用点。
    if (/\bdef\s+[\w.]*$/.test(linePrefix(text, m.index))) continue;
    n += 1;
  }
  return n;
}

function ratchet(kind, registry, matchRe, countdownTarget) {
  const reg = new Map(registry.map((r) => [r.file, r]));
  const actual = new Map();
  for (const f of files) {
    const n = countSignSites(f.text, matchRe);
    if (n > 0) actual.set(f.rel, n);
  }
  let total = 0;
  for (const [file, n] of actual) {
    total += n;
    const r = reg.get(file);
    if (!r) {
      bad(
        `V${kind.id} ${file}: ${n} ${kind.label} sign site(s) but the file is not registered — ` +
          `register it in openspec/kill-gate-primitives.json (${kind.key}) with a count and a reason`
      );
    } else if (n > r.count) {
      bad(
        `V${kind.id} ${file}: ${n} ${kind.label} sign site(s) exceed the registered ratchet ${r.count} — ` +
          `the count may only go DOWN (a new kill leg must take a judge/human permit, not mint its own)`
      );
    }
  }
  for (const r of registry) {
    if (!existsSync(join(root, r.file))) {
      if (!partialTree) bad(`V${kind.id} registered ${kind.label} sign file is missing: ${r.file}`);
      continue;
    }
    if (!actual.has(r.file))
      bad(
        `V${kind.id} ${r.file}: registered with ${r.count} ${kind.label} sign site(s) but none found — ` +
          `lower the registered count (the ratified countdown must stay honest)`
      );
  }
  ok(
    `V${kind.id} ${kind.label} sign-site ratchet: ${total} actual / ` +
      `${registry.reduce((a, r) => a + r.count, 0)} registered — countdown ${total} -> ${countdownTarget}`
  );
  return total;
}

const detectorTotal = ratchet(
  { id: 8, key: 'detectorSignSites', label: 'detector' },
  json.detectorSignSites || [],
  /detectorKill\s*\(/g,
  0
);
const humanTotal = ratchet(
  { id: 9, key: 'humanSignSites', label: 'human' },
  json.humanSignSites || [],
  /KillPermit\.human(?:Command)?\s*\(|(?<![A-Za-z0-9_.])human(?:Command)?\s*\(/g,
  0
);

// ── V10 killgate 导入棘轮（包外一律写全限定名）──
const importRegistry = new Map((json.killgateImportFiles || []).map((r) => [r.file, r]));
for (const f of files) {
  const imports = f.text.match(/^[ \t]*import[^\n]*killgate[^\n]*$/gm) || [];
  if (imports.length === 0) continue;
  const r = importRegistry.get(f.rel);
  if (!r) {
    bad(
      `V10 ${f.rel}: imports a killgate symbol (${imports.map((s) => s.trim()).join(' ; ')}) but the file is ` +
        `not registered — either write the fully-qualified name, or register the file in ` +
        `openspec/kill-gate-primitives.json (killgateImportFiles) with the imported names`
    );
    continue;
  }
  const allowed = new Set(r.names || []);
  for (const line of imports) {
    const m = /^[ \t]*import\s+(.+)$/.exec(line);
    const spec = (m ? m[1] : '').trim();
    const names = /[{}]/.test(spec)
      ? spec
          .replace(/^[^{]*\{/, '')
          .replace(/\}.*$/, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [spec.split('.').pop()];
    for (const n of names) {
      if (!allowed.has(n))
        bad(
          `V10 ${f.rel}: imports '${n}' from killgate but only ${JSON.stringify([...allowed])} is registered ` +
            `for this file — widen the registration (and its reason) or use the qualified name`
        );
    }
  }
}
// 别名导入的第二道闸：**导入了 killgate 的文件**里出现的裸 `judge(` 调用只准在判官签票文件
// （防 `import …judge` 之后 `judge(...)` 绕过 V7 的文本指纹）。没导入 killgate 的文件里
// `judge(` 是本地同名函数（`RuleJudgeLeg` 等处），不归本门禁管。
for (const f of files) {
  const imports = f.text.match(/^[ \t]*import[^\n]*killgate[^\n]*$/gm) || [];
  if (imports.length === 0 || f.rel === judgeMint) continue;
  let bare = 0;
  const re = /(?<![A-Za-z0-9_.])judge\s*\(/g;
  let m;
  while ((m = re.exec(f.text)) !== null) {
    if (/\bdef\s+[\w.]*$/.test(linePrefix(f.text, m.index))) continue;
    bare += 1;
  }
  if (bare > 0)
    bad(
      `V10 ${f.rel}: imports killgate and calls bare judge(...) ${bare} time(s) — only ${judgeMint} may ` +
        `call judge(); everywhere else the judge permit arrives through KillGate`
    );
}
ok(
  `V10 killgate imports confined to ${(json.killgateImportFiles || []).length} registered file(s) ` +
    `(bare judge(...) only in the gate)`
);

// ── V11 failNode 无票调用点封闭清单 ──
const enclosingDef = (src, idx) => {
  const before = src.slice(0, idx);
  const dm = [
    ...before.matchAll(/\n[ \t]*(?:private(?:\[[\w]*\])?[ \t]+|protected[ \t]+)?def[ \t]+([A-Za-z_][\w]*)/g),
  ];
  return dm.length ? dm[dm.length - 1][1] : '?';
};
const failNodeRegistry = new Map((json.failNodeNoPermitSites || []).map((r) => [`${r.file}#${r.function}`, r]));
const seenNoPermit = new Set();
for (const f of files) {
  let idx = 0;
  for (;;) {
    const at = f.text.indexOf('failNode(', idx);
    if (at < 0) break;
    idx = at + 1;
    const before = f.text[at - 1];
    if (before && /[A-Za-z0-9_]/.test(before)) continue;
    const args = topLevelArgs(f.text, at + 'failNode'.length);
    if (!args) {
      bad(`V11 failNode: unbalanced parentheses at ${f.rel}:${at}`);
      continue;
    }
    if (args.some((a) => /permit/.test(a))) continue;
    const fn = enclosingDef(f.text, at);
    const key = `${f.rel}#${fn}`;
    seenNoPermit.add(key);
    if (!failNodeRegistry.has(key))
      bad(
        `V11 ${f.rel}: failNode(...) inside '${fn}' carries no permit and is not on the closed list — ` +
          `either thread the authorizing permit (permit = Some(p)) or register the call site in ` +
          `openspec/kill-gate-primitives.json (failNodeNoPermitSites) with a non-kill reason`
      );
  }
}
for (const [key, r] of failNodeRegistry) {
  if (!existsSync(join(root, r.file))) {
    if (!partialTree) bad(`V11 registered no-permit failNode file is missing: ${r.file}`);
    continue;
  }
  if (!seenNoPermit.has(key))
    bad(
      `V11 ${r.file}: registered no-permit failNode call in '${r.function}' but none found — ` +
        `the closed list must match the code exactly (a permitting change must shrink this list)`
    );
}
ok(
  `V11 failNode no-permit call sites are a closed list of ${(json.failNodeNoPermitSites || []).length} ` +
    `entr(ies) (all ${seenNoPermit.size} actual sites registered; any new one turns this red)`
);

// ── V12 事件词表落地（P6 / design §13） ──
// 取证能力靠的是**事件名与字段**在日志里稳定存在：只要有人重命名一个事件，历史日志与
// `scripts/replay-kill-gate.mjs` 的扫描就同时失效，而没有任何编译错误。所以事件词表在这里被
// 钉成「每个事件名必须在 `src/main` 的真实落点出现」——改名/删事件 ⇒ 立刻红。
const KILL_GATE_EVENTS = [
  'kill-gate-suspect',
  'kill-gate-verdict',
  'kill-gate-permit',
  'kill-gate-exec',
  'kill-gate-card',
  'kill-gate-judge-failure',
  'kill-gate-dedup',
  'kill-gate-wait-tick',
];
// fixture 树只要带上真正的 `KillGate.scala` 就判词表（负控可做单事件删除实验）；否则跳过。
const eventTreeInScope = !partialTree || files.some((f) => f.rel.endsWith('processor/KillGate.scala'));
for (const ev of KILL_GATE_EVENTS) {
  if (!eventTreeInScope) break;
  const hits = files.filter((f) => (f.raw || f.text).includes(ev));
  if (hits.length === 0)
    bad(
      `V12 event vocabulary: '${ev}' (design §13) never appears in src/main — a renamed/removed event ` +
        `silently breaks forensics (historical logs and scripts/replay-kill-gate.mjs both scan for it)`
    );
}
if (eventTreeInScope)
  ok(
    `V12 kill-gate event vocabulary present for all ${KILL_GATE_EVENTS.length} events ` +
      `(design §13: suspect|verdict|permit|exec|card|judge-failure|dedup|wait-tick)`
  );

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
