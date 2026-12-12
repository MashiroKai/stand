#!/usr/bin/env node
/**
 * check-readme-links.mjs — README 链接门（相对链接 + 外链可达性）
 * ------------------------------------------------------------------
 * 病史（2026-12-12 批 1）：README 里 7 张配图写了却从未入库（根 `docs/` 被整目录
 * 忽略），线上 raw 全 404；同批又发现 `https://mystand.space/docs` 是 404（真实路径
 * 是 `/zh/docs`、`/en/docs`）。两类断链的共同点是「写的时候没人真去取一次」。
 *
 * 判定面分两条：
 *   A 面 仓内相对链接（markdown 链接/图片、HTML img src）必须命中实文件；
 *        PNG 逐张验头（PNG 魔数 + 宽高）并卡单张 2 MB 上限；未被引用的
 *        docs/assets/readme/ 文件报 ORPHAN（只提示，不算红）。
 *   B 面 外链 HTTP 可达性：正文与代码块里的 http(s) URL 逐个实测，全部按
 *       「2xx/3xx 才可达」判；`KNOWN_EXCEPTIONS` 里的前缀是**显式已知例外**
 *       （逐条带理由），命中时打印 [KNOWN-EXCEPTION] 且不计入失败。
 *
 * 用法：
 *   node scripts/check-readme-links.mjs                 # 当前目录，在线实测
 *   node scripts/check-readme-links.mjs --root <dir>    # 换检出根
 *   node scripts/check-readme-links.mjs --offline       # 断网环境：只跑 A 面
 *   node scripts/check-readme-links.mjs --json          # 机器可读，给门禁/证据留档
 *   node scripts/check-readme-links.mjs --timeout 20000
 *
 * Exit 0 = 全绿；非 0 = 有断链 / 外链不可达 / 文件缺失。
 * 依赖：Node ≥ 18（内置 fetch）。无第三方包。
 */
import { readFileSync, existsSync, statSync, openSync, readSync, closeSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opts = { root: process.cwd(), offline: false, json: false, timeout: 20_000 };
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--root') opts.root = resolve(argv[++i] || '.');
  else if (a === '--offline') opts.offline = true;
  else if (a === '--json') opts.json = true;
  else if (a === '--timeout') opts.timeout = Number(argv[++i] || 20000);
  else if (a === '--help' || a === '-h') {
    console.log('usage: node scripts/check-readme-links.mjs [--root DIR] [--offline] [--json] [--timeout MS]');
    process.exit(0);
  }
}

// 显式已知例外：前缀 -> 理由。只收「改名前必然 404」的地址，
// 不允许用它遮盖真正的断链（每条都必须写清为什么）。
// 2026-12-12 20:2x 复核：作者已在后台完成改名（MashiroKai/Nebflow → stand，
// 旧地址 301）。此条自此**不再触发**，保留为回归哨兵——万一地址再退回 404，
// 它会以 [KNOWN-EXCEPTION] 显式打印而不是静默红/静默绿。
const KNOWN_EXCEPTIONS = [
  {
    prefix: 'https://github.com/MashiroKai/stand',
    reason:
      'repo rename MashiroKai/Nebflow -> MashiroKai/stand was pending until 2026-12-12 (author action); ' +
      'kept as a regression sentinel — it now resolves 200 and only fires if the address regresses to 404',
  },
];

const FILES = ['README.md', 'README.en.md'];
const PNG_MAX = 2 * 1024 * 1024;
const ASSET_DIR = 'docs/assets/readme';

function pngSize(path) {
  const fd = openSync(path, 'r');
  const buf = Buffer.alloc(24);
  readSync(fd, buf, 0, 24, 0);
  closeSync(fd);
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

const exceptionFor = (url) => KNOWN_EXCEPTIONS.find((e) => url.startsWith(e.prefix));

// 本地口不实测：README 里的 localhost 是「读者自己机器上的那个实例」，
// 检出机器上有没有服务在跑与文档正确性无关（在线探测反而会假红/假绿）。
const LOCAL_HOST = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i;

// ── A 面：仓内相对链接 ─────────────────────────────────────────────────────
const FENCE = /^\s*(```|~~~)/;
const results = { relative: [], external: [], orphans: [], problems: [] };
let relativeCount = 0;

for (const f of FILES) {
  const abs = join(opts.root, f);
  if (!existsSync(abs)) {
    results.problems.push({ kind: 'missing-file', file: f });
    continue;
  }
  const text = readFileSync(abs, 'utf8');
  let inFence = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (FENCE.test(line)) { inFence = !inFence; return; }
    if (inFence) return;
    for (const m of line.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const clean = target.split('#')[0];
      if (!clean) continue;
      relativeCount += 1;
      const file = join(dirname(abs), clean);
      const entry = { file: f, line: i + 1, target: clean, exists: existsSync(file) };
      if (!entry.exists) {
        entry.status = 'BROKEN';
        results.problems.push({ kind: 'broken-relative', ...entry });
      } else {
        const st = statSync(file);
        if (st.size === 0) {
          entry.status = 'EMPTY';
          results.problems.push({ kind: 'empty-relative', ...entry });
        }
        if (/\.png$/i.test(clean)) {
          const dim = pngSize(file);
          if (!dim) {
            entry.status = 'NOT-PNG';
            results.problems.push({ kind: 'not-png', ...entry });
          } else {
            entry.bytes = st.size;
            entry.dims = `${dim.w}x${dim.h}`;
            entry.status = st.size > PNG_MAX ? 'TOO-BIG' : 'ok';
            if (st.size > PNG_MAX) results.problems.push({ kind: 'png-too-big', ...entry });
          }
        } else {
          entry.bytes = st.size;
          entry.status = 'ok';
        }
      }
      results.relative.push(entry);
    }
  });
}

const assetDir = join(opts.root, ASSET_DIR);
if (existsSync(assetDir)) {
  const referenced = new Set(results.relative.map((r) => r.target));
  for (const name of readdirSync(assetDir)) {
    const rel = `${ASSET_DIR}/${name}`;
    if (!referenced.has(rel)) results.orphans.push(rel);
  }
}

// ── B 面：外链可达性 ───────────────────────────────────────────────────────
async function probe(url) {
  const attempt = async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeout);
    // 只用 GET：GitHub 对已知 404 的仓库路径会回 HEAD 200，HEAD 一次会把
    // 真断链判成可达（2026-12-12 抽检实测 /MashiroKai/stand/releases 即此形态）。
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: ctl.signal,
        headers: { 'user-agent': 'stand-readme-link-check/1 (+https://mystand.space)' },
      });
      const r = { status: res.status, final: res.url };
      return { ...r, ok: r.status >= 200 && r.status < 400 };
    } catch (e) {
      return { status: 0, ok: false, error: String(e && e.message ? e.message : e) };
    } finally {
      clearTimeout(timer);
    }
  };
  // 传输层失败（status 0）重试一次：瞬时抖动不该被记成「不可达」。
  let r = await attempt();
  if (r.status === 0) {
    await new Promise((res) => setTimeout(res, 1200));
    r = await attempt();
  }
  return r;
}

if (!opts.offline) {
  const urls = new Set();
  for (const f of FILES) {
    const abs = join(opts.root, f);
    if (!existsSync(abs)) continue;
    for (const m of readFileSync(abs, 'utf8').matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
      urls.add(m[0].replace(/[.,;:]+$/, ''));
    }
  }
  const all = [...urls].sort();
  const list = all.filter((u) => !LOCAL_HOST.test(u));
  for (const u of all.filter((u) => LOCAL_HOST.test(u))) {
    results.external.push({ url: u, status: '-', verdict: 'local', note: 'local endpoint — not probed' });
  }
  // 串行探测：本机对 github.com 并发建连会被复位（ECONNRESET，2026-12-12 实测
  // 两个并发请求双双失败、单个必成），并发会把「可达」误判成断链。串行 + 间距
  // 是这里唯一可靠的姿势；URL 量级只有十几个，代价可忽略。
  for (let i = 0; i < list.length; i += 1) {
    const url = list[i];
    const g = { url, ...(await probe(url)) };
    const ex = exceptionFor(url);
    if (ex) g.exception = ex.reason;
    if (g.ok) g.verdict = 'ok';
    else if (ex) g.verdict = 'known-exception';
    else {
      g.verdict = 'FAIL';
      results.problems.push({ kind: 'external-unreachable', ...g });
    }
    results.external.push(g);
    if (i < list.length - 1) await new Promise((r) => setTimeout(r, 350));
  }
}

// ── 报告 ──────────────────────────────────────────────────────────────────
if (opts.json) {
  console.log(JSON.stringify({
    generatedAt: new Date().toISOString(),
    files: FILES,
    relativeLinks: relativeCount,
    externalChecked: results.external.length,
    relative: results.relative,
    external: results.external,
    orphans: results.orphans,
    problems: results.problems,
    verdict: results.problems.length === 0 ? 'GREEN' : 'RED',
  }, null, 2));
} else {
  for (const r of results.relative) {
    if (r.status === 'ok' && r.dims) console.log(`ok png   ${r.target}  ${r.dims}  ${(r.bytes / 1024).toFixed(0)}KB`);
    else if (r.status === 'ok') console.log(`ok       ${r.target}  ${(r.bytes / 1024).toFixed(1)}KB`);
    else console.log(`${r.status.padEnd(8)} ${r.file}:${r.line}  ${r.target}`);
  }
  if (results.external.length) {
    console.log('');
    for (const e of results.external) {
      const tag = e.verdict === 'ok' ? 'ok ' : e.verdict === 'known-exception' ? 'EXC'
        : e.verdict === 'local' ? 'LOC' : 'BAD';
      const note = e.verdict === 'known-exception' ? `\n         [KNOWN-EXCEPTION] ${e.exception}`
        : e.verdict === 'local' ? `\n         [LOCAL] ${e.note}` : '';
      const err = e.error ? `\n         [ERROR] ${e.error}` : '';
      console.log(`${tag} ${String(e.status).padEnd(4)} ${e.url}${note}${err}`);
    }
  }
  for (const o of results.orphans) console.log(`ORPHAN   ${o} (present but not referenced)`);
  const exc = results.external.filter((e) => e.verdict === 'known-exception').length;
  const loc = results.external.filter((e) => e.verdict === 'local').length;
  console.log('');
  console.log(
    `A: ${relativeCount} relative link(s) — ` +
    `${results.relative.filter((r) => r.status === 'ok').length} resolve`,
  );
  console.log(
    opts.offline
      ? 'B: skipped (--offline)'
      : `B: ${results.external.length} external URL(s) — ` +
        `${results.external.filter((e) => e.verdict === 'ok').length} reachable, ` +
        `${exc} known-exception, ${loc} local (not probed), ` +
        `${results.external.filter((e) => e.verdict === 'FAIL').length} unreachable`,
  );
  console.log(results.problems.length === 0
    ? 'VERDICT: GREEN — 零断链、零不可达'
    : `VERDICT: RED — ${results.problems.length} problem(s)`);
}
process.exit(results.problems.length === 0 ? 0 : 1);
