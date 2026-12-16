#!/usr/bin/env node
// check-dispatcher-seal.mjs — dispatcher 模式封存/退役闸（dispatcher-seal 批 2026-11-18；
// 2026-12-10 Batch 1 起封存下沉到词表单源 ModeParam——本闸按现行契约重锚，见下）。
//
// 历史（2026-11-18 作者令）：「先不修复 派个批 报delegate的dispatcher模式封存
// 然后立即重启 让kernel来做」。当时做法 = 派发点套 DispatcherSeal.resolveForDispatch
// （config 开关 delegate.dispatcherMode = "sealed"/"enabled"）。
// 2026-12-10 Batch 1（d3171c067）把 dispatcher 彻底退役：`ModeParam.resolve` 对
// `mode=dispatcher` 直接返回 Left(DispatcherRemoved)（错误码
// DELEGATE_MODE_DISPATCHER_RETIRED），`ModeWords` / `isModeWord` 值域只剩 kernel。
// 这比配置开关**更强**：不存在能把 dispatcher 放出来的配置；DispatcherSeal 对象
// （出辞/开关解析/回归锚点）保留不删，但派发点不再经过它（un-gated 是因为门上移到
// 词表单源，不是因为开闸）。
//
// ── Judgement table (the whole gate) ────────────────────────────────────────
//   T1  Scan face    = 4 files must exist:
//        - src/main/scala/nebflow/core/delegate/DispatcherSeal.scala (retained seal)
//        - src/main/scala/nebflow/core/delegate/DualMode.scala       (ModeParam vocabulary single source)
//        - src/main/scala/nebflow/core/tools/DelegateTool.scala      (dispatch point)
//        - src/test/scala/nebflow/core/delegate/DispatcherSealSpec.scala (S1/S2/S3)
//   T2  Sealed-by-default = the fail-safe parse in DispatcherSeal.scala ends in
//        `.getOrElse(Sealed)` (absent node / absent key / unintelligible word all
//        land on Sealed — fail-closed), and the config node decoder carries the
//        raw `delegate` node (shared/config.scala).
//   T3  Rejection path wired = DelegateTool's dispatch leg resolves through the
//        vocabulary single source `nebflow.core.delegate.ModeParam.resolve(modeParam)`
//        exactly once, and `ModeParam.resolve` explicitly rejects `dispatcher`
//        with `Left(DispatcherRemoved)` (DELEGATE_MODE_DISPATCHER_RETIRED) — no
//        silent downgrade to kernel, no config switch can un-retire it.
//        Therefore the old DispatcherSeal.resolveForDispatch call at the dispatch
//        site must be GONE (count 0); keeping it would be a dead second gate.
//   T4  Recoverable switch (retained) = DispatcherSeal.scala declares
//        `Enabled = "enabled"` and the parse admits exactly that word
//        (`filter(_ == Enabled)`); sealed message carries its code + way out +
//        switch verbatim (the object stays for spec/history, not for un-gating).
//   T5  Probe-before-trust = every detector regex must hit a synthetic sample
//        (zero-hit readings are only trusted after a positive probe).
//
// Run: node scripts/check-dispatcher-seal.mjs
// Exit 0 = all green; 1 = drift detected (file:line readings printed).

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const FILES = {
  seal: 'src/main/scala/nebflow/core/delegate/DispatcherSeal.scala',
  mode: 'src/main/scala/nebflow/core/delegate/DualMode.scala',
  tool: 'src/main/scala/nebflow/core/tools/DelegateTool.scala',
  spec: 'src/test/scala/nebflow/core/delegate/DispatcherSealSpec.scala',
  config: 'src/main/scala/nebflow/shared/config.scala',
};

// T2: fail-closed default in the config parse (getOrElse(Sealed), not Enabled).
const RE_SEALED_DEFAULT = /\.getOrElse\(Sealed\)/;
// T2b: the raw delegate node reaches the config decoder (hot-read face).
const RE_CONFIG_NODE = /delegate:\s*Option\[io\.circe\.Json\]\s*=\s*None/;
// T3: the dispatch leg resolves through the vocabulary single source.
const RE_DISPATCH_RESOLVE = /nebflow\.core\.delegate\.ModeParam\.resolve\(modeParam\)/;
// T3b: the retired seal call must not linger at the dispatch site (dead second gate).
const RE_OLD_SEAL_CALL = /DispatcherSeal\.resolveForDispatch\(/;
// T3c: ModeParam rejects dispatcher explicitly (retired, never downgraded).
const RE_RETIRED_REJECT = /case Some\(DualModeConfig\.ModeDispatcher\) => Left\(DispatcherRemoved\)/;
const RE_RETIRED_CODE = /DELEGATE_MODE_DISPATCHER_RETIRED/;
// T3d: the mode word list admits kernel only (dispatcher is not a word any more).
const RE_MODE_WORDS = /val ModeWords: List\[String\] = List\(ModeKernel\)/;
const RE_IS_MODE_WORD = /def isModeWord\(s: String\): Boolean = s == ModeKernel/;
// T3e: the sealed rejection / retained DispatcherSeal carries a seal-specific code + way out + switch.
const RE_SEAL_CODE = /DELEGATE_DISPATCHER_SEALED/;
const RE_SEAL_WAYOUT = /mode=\\"kernel\\"/;
const RE_SEAL_SWITCH = /delegate\.dispatcherMode=\\"enabled\\"/;
// T4: exactly-one recovery word, admitted by the parse.
const RE_ENABLED_WORD = /val Enabled: String = "enabled"/;
const RE_ENABLED_ADMIT = /\.filter\(_ == Enabled\)/;

// T5: synthetic samples — the probes that make zero-hit readings trustworthy.
const PROBE_SEALED_DEFAULT = '      .getOrElse(Sealed)';
const PROBE_DISPATCH_RESOLVE = '        nebflow.core.delegate.ModeParam.resolve(modeParam) match';
const PROBE_OLD_SEAL_CALL = '        DispatcherSeal.resolveForDispatch(modeParam, dispatcherSealMode) match';
const PROBE_RETIRED_REJECT = '      case Some(DualModeConfig.ModeDispatcher) => Left(DispatcherRemoved)';
const PROBE_RETIRED_CODE = '      "（dispatcher / FlowMap 编排模式已退役）(DELEGATE_MODE_DISPATCHER_RETIRED)"';
const PROBE_MODE_WORDS = '  val ModeWords: List[String] = List(ModeKernel)';
const PROBE_IS_MODE_WORD = '  def isModeWord(s: String): Boolean = s == ModeKernel';
const PROBE_SEAL_WAYOUT = '  val m = "dispatch with mode=\\"kernel\\" instead"';
const PROBE_SEAL_SWITCH = '  val s = "delegate.dispatcherMode=\\"enabled\\" in stand.json"';
const PROBE_ENABLED_ADMIT = '      .filter(_ == Enabled)';

const failures = [];
let checks = 0;

function pass(msg) { checks++; console.log(`OK:   ${msg}`); }
function fail(msg) { checks++; failures.push(msg); console.log(`FAIL: ${msg}`); }
function fresh(re, flags) { return new RegExp(re.source, flags); }
function occurrences(text, re) { const m = text.match(fresh(re, 'g')); return m ? m.length : 0; }
function show(rel, line, text) { return `${rel}:${line}: ${text.trim()}`; }
function firstHit(text, re) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) if (fresh(re).test(lines[i])) return { line: i + 1, text: lines[i] };
  return null;
}

// ── T1: scan face present ───────────────────────────────────────────────────
const files = {};
for (const [key, rel] of Object.entries(FILES)) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) { fail(`T1 scan face missing: ${rel}`); continue; }
  files[key] = readFileSync(abs, 'utf8');
}
const present = Object.keys(files).length;
if (present !== Object.keys(FILES).length) {
  console.log(`\nFAILED (${failures.length} problem(s)) — scan face incomplete`);
  process.exit(1);
}
pass(`T1 scan face present: ${Object.values(FILES).join(', ')}`);

// ── T5: probe-before-trust ──────────────────────────────────────────────────
const probes = [
  [RE_SEALED_DEFAULT, PROBE_SEALED_DEFAULT, 'sealed-default detector'],
  [RE_DISPATCH_RESOLVE, PROBE_DISPATCH_RESOLVE, 'dispatch-resolve detector'],
  [RE_OLD_SEAL_CALL, PROBE_OLD_SEAL_CALL, 'old-seal-call detector'],
  [RE_RETIRED_REJECT, PROBE_RETIRED_REJECT, 'retired-reject detector'],
  [RE_RETIRED_CODE, PROBE_RETIRED_CODE, 'retired-code detector'],
  [RE_MODE_WORDS, PROBE_MODE_WORDS, 'mode-word-list detector'],
  [RE_IS_MODE_WORD, PROBE_IS_MODE_WORD, 'isModeWord detector'],
  [RE_SEAL_WAYOUT, PROBE_SEAL_WAYOUT, 'way-out detector'],
  [RE_SEAL_SWITCH, PROBE_SEAL_SWITCH, 'switch-name detector'],
  [RE_ENABLED_ADMIT, PROBE_ENABLED_ADMIT, 'enabled-admit detector'],
];
for (const [re, sample, label] of probes) {
  if (fresh(re).test(sample)) pass(`T5 ${label} hits its synthetic sample`);
  else fail(`T5 ${label} MISSES its synthetic sample (detector is dead): ${sample.trim()}`);
}

// ── T2/T4: retained seal object (fail-closed parse, recovery word, message) ──
{
  const seal = files.seal;
  const n = occurrences(seal, RE_SEALED_DEFAULT);
  if (n >= 1) pass(`T2 fail-closed default present (${n}x .getOrElse(Sealed)): ${FILES.seal}`);
  else fail(`T2 sealed default parse is gone — unintelligible config would no longer land on Sealed: ${FILES.seal}`);

  const h = firstHit(seal, RE_ENABLED_WORD);
  if (h) pass(`T4 recovery word declared: ${show(FILES.seal, h.line, h.text)}`);
  else fail(`T4 recovery word "enabled" is not declared: ${FILES.seal}`);

  const a = occurrences(seal, RE_ENABLED_ADMIT);
  if (a === 1) pass(`T4 parse admits exactly the Enabled word (1x .filter(_ == Enabled))`);
  else fail(`T4 enabled-admission count != 1 (got ${a}) — the switch must admit precisely "enabled"`);

  if (RE_SEAL_CODE.test(seal)) pass(`T3 seal-specific error code present: DELEGATE_DISPATCHER_SEALED`);
  else fail(`T3 seal rejection no longer carries its own code (DELEGATE_DISPATCHER_SEALED)`);

  const w = firstHit(seal, RE_SEAL_WAYOUT);
  if (w) pass(`T3 sealed message points at the kernel way out: ${show(FILES.seal, w.line, w.text)}`);
  else fail(`T3 sealed message lost the mode="kernel" way out`);

  const s = firstHit(seal, RE_SEAL_SWITCH);
  if (s) pass(`T3 sealed message names the recovery switch verbatim: ${show(FILES.seal, s.line, s.text)}`);
  else fail(`T3 sealed message lost the delegate.dispatcherMode="enabled" recovery hint`);

  if (!RE_CONFIG_NODE.test(files.config)) fail(`T2 raw delegate node missing from the config decoder: ${FILES.config}`);
  else pass(`T2 raw delegate node reaches the config decoder (hot-read face): ${FILES.config}`);
}

// ── T3: rejection path is wired at the vocabulary single source ─────────────
{
  const tool = files.tool;
  const r = occurrences(tool, RE_DISPATCH_RESOLVE);
  if (r === 1) pass(`T3 dispatch leg resolves through ModeParam.resolve(modeParam) (1x): ${FILES.tool}`);
  else fail(`T3 dispatch resolve count != 1 (got ${r}) — the dispatch leg must resolve through ModeParam: ${FILES.tool}`);

  const old = firstHit(tool, RE_OLD_SEAL_CALL);
  if (!old) pass(`T3 retired DispatcherSeal.resolveForDispatch removed from the dispatch site (no dead second gate)`);
  else fail(`T3 old seal-gate call still at the dispatch site (dispatcher is retired below the seal now): ${show(FILES.tool, old.line, old.text)}`);

  const mode = files.mode;
  const rr = occurrences(mode, RE_RETIRED_REJECT);
  if (rr === 1) pass(`T3 ModeParam explicitly rejects dispatcher via Left(DispatcherRemoved) (1x): ${FILES.mode}`);
  else fail(`T3 retired-dispatcher reject count != 1 (got ${rr}) — dispatcher could silently pass through: ${FILES.mode}`);

  if (RE_RETIRED_CODE.test(mode)) pass(`T3 retired rejection carries its own code: DELEGATE_MODE_DISPATCHER_RETIRED`);
  else fail(`T3 retired rejection lost its code (DELEGATE_MODE_DISPATCHER_RETIRED): ${FILES.mode}`);

  if (RE_MODE_WORDS.test(mode) && RE_IS_MODE_WORD.test(mode)) {
    pass(`T3 mode vocabulary admits kernel only (ModeWords = List(ModeKernel), isModeWord = s == ModeKernel)`);
  } else {
    fail(`T3 mode vocabulary still admits words beyond kernel — dispatcher could re-enter: ${FILES.mode}`);
  }
}

// ── S-face: the three-group spec declares the seal/retire contract ──────────
{
  const spec = files.spec;
  for (const marker of [
    ['S1 sealed/retired-state explicit reject', /S1a 封存\/退役态下 dispatcher 被拒/],
    ['S1 rejection copy states way out and recovery', /S1b 拒绝文案说得出路与恢复方法/],
    ['S2 enabled state still refuses retired dispatcher', /S2a enabled 态下 dispatcher 仍被退役拒绝/],
    ['S3 kernel regression untouched', /S3a mode=kernel 回归/],
    ['no silent downgrade assertion', /S1c 绝不静默降级/],
    ['retired error code asserted in spec', /DELEGATE_MODE_DISPATCHER_RETIRED/],
  ]) {
    if (marker[1].test(spec)) pass(`spec declares: ${marker[0]}`);
    else fail(`spec lost the assertion group: ${marker[0]}`);
  }
}

// ── summary ─────────────────────────────────────────────────────────────────
if (failures.length === 0) {
  console.log(`\nPASS: dispatcher is retired at the ModeParam vocabulary single source with an explicit reject and zero silent downgrade (${checks} assertions).`);
  process.exit(0);
}
console.log(`\nFAILED (${failures.length} of ${checks} assertions):`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(1);
