#!/usr/bin/env node
// check-ack-phrases.mjs — ✻ 字句池退役哨兵（retire-report-block PR B 重写）
//
// 历史：ack-badge-pool 批（2026-11-23）为零 report 块回合建了 ack 字句池，
// 取词分派 = durationBadges.js `pickTurnPhrase`（hasOutputBlock → think 池 /
// 否则 ack 池）。本哨兵的旧形态把「ack 池非空对齐 / {d} 占位 / 取词分派单点 /
// 轮换同构」钉住。
//
// retire-report-block PR B（design §5）：`<report>` 块体系整体退役 ⇒ 块判据
// `hasOutputBlock` 不再存在 ⇒ 挂在它上面的 ack 池与其分派一并退役；✻ 字句回到
// 报告块纪元之前的单一池（think 池）。本哨兵随之翻转为**退役哨兵 + 既有 think 池
// 契约**：
//
//   A 退役钉         一、语言包（全部 locale 文件）零 `ack.*` 键；
//                    二、durationBadges.js 零 `ACK_COUNT` / `pickAckPhrase` /
//                        `hasOutputBlock` / `outputTag.js` 引用；
//                    三、`pickTurnPhrase` 仍在（调用面签名不变）且只走 think 池。
//   B think 池契约   每条 `think.*` 恰一个 `{d}` 占位（既有池契约，不被顺手破坏）。
//   C 取词/轮换单点  `createDurationBadgeElement` 的 phrase 经 `pickTurnPhrase`；
//                    `pickThinkingPhrase` / `pickTurnPhrase` 共用 `pickFromPool`
//                    （seed 取模 + 无种子随机回落）。
//
// Exit 0 = clean；exit 1 = 违规逐条列出判据 id；exit 2 = 环境错误。
// 本地：node scripts/check-ack-phrases.mjs；登记于 scripts/run-checks.mjs（static
// profile）与 Makefile（`make ack-phrases`）。
//
// Usage: node scripts/check-ack-phrases.mjs [--json]

import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLocales } from './lib/locale-entries.mjs';

const ROOT = process.env.ACK_GATE_ROOT
  ? fileURLToPath(new URL('file://' + process.env.ACK_GATE_ROOT))
  : fileURLToPath(new URL('..', import.meta.url));
// 负控腿：ACK_GATE_ROOT=<旧提交检出> 重跑本闸必红（判据对缺陷敏感）。
const DURATION_BADGES = join(ROOT, 'src', 'main', 'resources', 'web', 'js', 'chat', 'durationBadges.js');
const LOCALES_DIR = join(ROOT, 'src', 'main', 'resources', 'web', 'js', 'locales');

const problems = [];
const rel = (p) => relative(ROOT, p);
const add = (id, msg) => problems.push({ id, msg });

/** 剔注释但保留整文件形态（块注释逐字符换空 + 行注释尾删），供 C 的正则。 */
function codeOnly(src) {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
  return noBlock.split('\n').map((l) => l.replace(/\/\/[^\r\n]*/g, '')).join('\n');
}
const readSrc = (p) => {
  try { return readFileSync(p, 'utf8'); } catch { return ''; }
};

// ── A1：语言包零 ack.* 键（池已退役）──────────────────────────────────────
const { names, byFile } = readLocales(LOCALES_DIR);
if (!names.length) {
  console.error(`环境错误：找不到 ${rel(LOCALES_DIR)} 下的 locale 文件`);
  process.exit(2);
}
for (const name of names) {
  for (const e of byFile.get(name)) {
    if (/^ack\.\d+$/.test(e.key)) add('A1', `${name} 仍有已退役的 ack 池键 ${e.key}: ${e.value}`);
  }
}

// ── B：think 池契约（每条恰一个 {d}）───────────────────────────────────────
for (const name of names) {
  for (const e of byFile.get(name)) {
    if (!/^think\.\d+$/.test(e.key)) continue;
    const hits = e.value.match(/\{d\}/g) || [];
    if (hits.length !== 1) add('B1', `${name} ${e.key} 的 {d} 占位数 = ${hits.length}（既有契约 = 恰 1）`);
  }
}

// ── A2 / C：durationBadges.js 退役钉 + 取词/轮换单点 ───────────────────────
{
  const raw = readSrc(DURATION_BADGES);
  if (!raw) add('A2', `${rel(DURATION_BADGES)} 缺席`);
  const src = codeOnly(raw);
  if (/outputTag\.js/.test(src)) add('A2', 'durationBadges.js 仍引用已删除的 outputTag.js');
  if (/\bhasOutputBlock\b/.test(src)) add('A2', 'durationBadges.js 仍有已退役的块判据 hasOutputBlock');
  if (/\bACK_COUNT\b/.test(src)) add('A2', 'durationBadges.js 仍有已退役的 ACK_COUNT 常量');
  if (/\bpickAckPhrase\b/.test(src)) add('A2', 'durationBadges.js 仍有已退役的 pickAckPhrase');
  if (/'ack\.'\s*\+/.test(src) || /"ack\."\s*\+/.test(src)) add('A2', 'durationBadges.js 仍拼 ack.* 键前缀');

  // pickTurnPhrase：调用面签名不变，体只掉 think 池。
  const ptAt = src.indexOf('export function pickTurnPhrase');
  const ptBody = ptAt >= 0 ? src.slice(ptAt, src.indexOf('\n}', ptAt) + 2) : '';
  if (!ptBody) add('C1', 'pickTurnPhrase 不在场（调用面签名锚消失）');
  else if (!/pickThinkingPhrase\s*\(/.test(ptBody)) {
    add('C1', 'pickTurnPhrase 未走 pickThinkingPhrase（think 池是唯一池）');
  }

  // createDurationBadgeElement：phrase 经 pickTurnPhrase(copyText, …)。
  const fnAt = src.indexOf('export function createDurationBadgeElement');
  const fnBody = fnAt >= 0 ? src.slice(fnAt, src.indexOf('\n}', fnAt) + 2) : '';
  if (!fnBody) add('C2', 'createDurationBadgeElement 不在场');
  else if (!/pickTurnPhrase\s*\(\s*copyText\s*,/.test(fnBody)) {
    add('C2', 'createDurationBadgeElement 的 phrase 未走 pickTurnPhrase(copyText, …)');
  }

  // 轮换单点：pickFromPool（seed 确定式取模 + 无种子随机回落），两函数共用。
  const pf = src.match(/function\s+pickFromPool[\s\S]*?\n\}/);
  if (!pf) add('C3', 'pickFromPool 轮换单点消失');
  else {
    const body = pf[0];
    if (!/\(\s*seed\s*%\s*count\s*\)\s*\+\s*count\s*\)\s*%\s*count/.test(body)) {
      add('C3', 'pickFromPool 缺 seed 确定式取模轮换');
    }
    if (!/Math\.floor\s*\(\s*Math\.random\s*\(\s*\)\s*\*\s*count\s*\)/.test(body)) {
      add('C3', 'pickFromPool 缺无种子随机回落');
    }
  }
  for (const fn of ['pickThinkingPhrase', 'pickTurnPhrase']) {
    const at = src.indexOf(`export function ${fn}`);
    const body = at >= 0 ? src.slice(at, src.indexOf('\n}', at)) : '';
    if (fn === 'pickTurnPhrase') continue; // delegates to pickThinkingPhrase (checked above)
    if (!/pickFromPool\s*\(/.test(body)) add('C4', `${fn}() 未走 pickFromPool 共用单点`);
  }
}

// ── 输出 ──────────────────────────────────────────────────────────────────
const json = process.argv.includes('--json');
if (json) {
  console.log(JSON.stringify({ ok: problems.length === 0, problems }, null, 2));
} else {
  console.log('check-ack-phrases: ✻ 字句池退役哨兵（A 退役钉 / B think 池 {d} 契约 / C 取词与轮换单点）');
  if (problems.length === 0) {
    console.log('  ✅ clean：ack 池与块判据已退役，think 池唯一、{d} 占位齐备、取词与轮换在单点上。');
  } else {
    for (const p of problems) console.log(`  ❌ [${p.id}] ${p.msg}`);
    console.log(`  ${problems.length} 条违规`);
  }
}
process.exit(problems.length === 0 ? 0 : 1);
