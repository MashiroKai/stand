#!/usr/bin/env node
// check-dupe-fetch.mjs — 同资源重复拉取静态门（同资源重复拉取专项 2026-12-16）。
//
// ── 为什么需要这道门 ────────────────────────────────────────────────────────
// 作者 2026-12-16 15:58 令：「排查同一种资源被反复拉取的问题，集中修复，并且形成规范
// 和自动化检查防止回归」。已有门禁各管一段，都不看「同一份资源被几个面各拉一次」：
//   · check-perf-redlines  管整表读 / 压缩管线 / 超频轮询；
//   · check-resource-field-surfaces 管字段 ↔ 展示面一致性；
//   · check-api-routes / check-js-types 管路由存在与类型。
// 本批真缺陷（收藏页缩略图/探针风暴、vendor qrcode 双装载器）都不是编译错，而是
// 「同一资源多写一份取数/装载事实」的形态，只能靠源码级的在册一致性来拦。
//
// ── 判据（写死在这里，不可事后重解释）──────────────────────────────────────
// A · 取字节直连登记：`js/nfTicket.js` / `js/nfFileCache.js` 之外的前端 JS 若直接调用
//     ticket 助手（ticketUrl / queuedTicketUrl / contentAddressedUrl / reMint /
//     urlWithTicket）或铸票助手（mintTickets / mintTicketsQueued / reMintAll），
//     即绕过账本 / 内容寻址单点的直连腿 ⇒ 必须登记在
//     scripts/check-dupe-fetch.exemptions.json 的 legA（file + fn 作用域路径 +
//     callee + 类别 + 理由）。未登记 = 红；登记了但该函数作用域里已无该调用 = 陈旧
//     豁免红。锚在**函数作用域路径**（如 `openOptimisticFile>load`）而非行号：行号随
//     提交漂移，函数锚稳定且把「豁免落在哪个函数」说清楚（同 check-resource-
//     field-surfaces 的函数锚纪律）。
// B · vendor 资产单一装载点：JS 源码里出现的 vendor 资产路径（`/vendor/…(.js|.css)`
//     ；模板字面量按本文件 const 字符串展开）必须在 VENDOR_OWNERS 登记唯一 owner 文件
//     （与 package.json.vendorAssets.loadedBy 同口径）。被第二个文件引用 = 红；
//     owner 不再引用 = 陈旧登记红；新资产未登记 = 红。修前形态 = botMode.js 与
//     socialPanel.js 各写一份 `/vendor/qrcode.js` 单飞装载器（两份事实必然漂移）。
// C · 手拼流量 URL 字面量：`/api/nf-file?path=` / `/api/nf-obj/` 的 URL 拼装单源 =
//     js/nfTicket.js。其它文件出现这类字面量必须登记在 legC（file + fn + match +
//     理由；仅允许纯检测/解析用途，如内嵌脚本里 src.indexOf(...)）。
//
// 零网络、零进程、纯源码 AST 扫描（acorn，同 check-markdown-contract /
// check-design-tokens）。不写第二套缓存/登记框架：豁免与 owner 都只此一份。
//
// ── 用法 ─────────────────────────────────────────────────────────────────────
//   node scripts/check-dupe-fetch.mjs                  # 判定（红 = exit 1 / 绿 = exit 0）
//   node scripts/check-dupe-fetch.mjs --list           # 打印全部抽取结果（排障）
//   node scripts/check-dupe-fetch.mjs --root=<dir>     # 换根（单测夹具用）
// 挂载：scripts/run-checks.mjs 的 `dupe-fetch`（static + frontend profile）。

import { parse } from 'acorn';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_ROOT_REL = 'src/main/resources/web';
export const WEB_JS_REL = `${WEB_ROOT_REL}/js`;
export const EXEMPTIONS_REL = 'scripts/check-dupe-fetch.exemptions.json';

/** 取字节 / 铸票直连助手（nfTicket.js 自身与 nfFileCache.js 账本单点除外）。 */
export const TICKET_CALLEES = new Set([
  'ticketUrl', 'queuedTicketUrl', 'contentAddressedUrl', 'reMint', 'urlWithTicket',
  'mintTickets', 'mintTicketsQueued', 'reMintAll',
]);
/** 两个基础设施文件是这些助手的单源实现，不算「绕过单点」。 */
export const INFRA_FILES = new Set(['js/nfTicket.js', 'js/nfFileCache.js']);

/** legA 豁免类别白名单（每类的语义见 exemptions JSON 的 categories 说明）。 */
export const CATEGORIES = new Set([
  'probe', 'download', 'stream', 'self-heal', 'batch-inject', 'content-addressed', 'legacy-fallback',
]);

/** legC 受管字面量（URL 拼装单源 = nfTicket.js）。 */
export const LEGC_PATTERNS = ['api/nf-file?path=', 'api/nf-obj/'];

/** vendor 资产 → 唯一 owner（相对 web 根；与 package.json.vendorAssets.loadedBy 同口径）。
 *  新增 vendor 资产必须先在 package.json.vendorAssets 登记来源/sha256，再在此登记 owner。 */
export const VENDOR_OWNERS = {
  'vendor/qrcode.js': { owner: 'js/vendorQr.js', reason: '二维码编码器单飞装载点（飞书绑定 QR + 渠道扫码绑定 QR 共用；2026-12-16 收口）' },
  'vendor/mermaid/mermaid.min.js': { owner: 'js/mermaidRenderer.js', reason: 'mermaid 围栏渲染懒装载（首见即注入，单飞）' },
  'vendor/katex.min.js': { owner: 'js/mathRender.js', reason: '数学公式懒装载（iframe 内注入，单飞）' },
  'vendor/katex.min.css': { owner: 'js/mathRender.js', reason: '与 katex.min.js 同次注入 <link>' },
  'vendor/codemirror-merge/codemirror-merge.min.js': { owner: 'js/diffView/cmLoader.js', reason: '差异视图共享组件懒装载（globalThis.NfCodeMirror）' },
  'vendor/pdfjs/pdf.min.js': { owner: 'js/viewers/pdf.js', reason: 'PDF viewer 懒装载' },
  'vendor/pdfjs/pdf.worker.min.js': { owner: 'js/viewers/pdf.js', reason: 'PDF worker 同 loader 配置' },
  'vendor/xlsx.full.min.js': { owner: 'js/viewers/xlsx.js', reason: 'xlsx viewer 懒装载' },
  'vendor/mammoth.min.js': { owner: 'js/viewers/docx.js', reason: 'docx viewer iframe srcdoc 内懒装载' },
  'vendor/monaco/vs/loader.js': { owner: 'js/monacoEditor.js', reason: 'Monaco AMD loader 单飞装载（window.monaco 已在本即早退）' },
  'vendor/monaco/vs/base/worker/workerMain.js': { owner: 'js/monacoEditor.js', reason: 'Monaco worker 入口（同 loader 配置）' },
};

const VENDOR_PATH_RE = /\/?vendor\/[A-Za-z0-9._\-\/]+\.(?:js|css)/g;

/** 目录递归：web/js 下全部 .js（相对路径用 '/'）。 */
function listJsFiles(root) {
  const base = join(root, ...WEB_JS_REL.split('/'));
  if (!existsSync(base)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'vendor') continue;
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        out.push(full);
      }
    }
  };
  walk(base);
  return out;
}

/** 相对 web 根的路径（`js/...`，与 exemptions / VENDOR_OWNERS 同口径）。 */
function relOf(root, file) {
  const webRoot = join(root, ...WEB_ROOT_REL.split('/'));
  return relative(webRoot, file).split(sep).join('/');
}

/** AST 遍历：带祖先栈（含当前节点）。只沿带 `type` 的 AST 节点递归。 */
function walkAst(tree, onNode) {
  const stack = [];
  const go = (node) => {
    stack.push(node);
    onNode(node, stack);
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) if (item && typeof item === 'object' && typeof item.type === 'string') go(item);
      } else if (value && typeof value === 'object' && typeof value.type === 'string') {
        go(value);
      }
    }
    stack.pop();
  };
  go(tree);
}

function keyName(key) {
  if (!key) return '';
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal') return String(key.value);
  if (key.type === 'PrivateIdentifier') return `#${key.name}`;
  return '';
}

/** 函数作用域路径（如 `openOptimisticFile>load`；顶层 = `<module>`）。 */
export function scopePath(ancestors) {
  const parts = [];
  for (let i = 0; i < ancestors.length; i++) {
    const n = ancestors[i];
    if (n.type !== 'FunctionDeclaration' && n.type !== 'FunctionExpression' && n.type !== 'ArrowFunctionExpression') continue;
    let name = n.id && n.id.type === 'Identifier' ? n.id.name : '';
    if (!name) {
      const parent = ancestors[i - 1];
      if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') name = parent.id.name;
      else if (parent?.type === 'Property' || parent?.type === 'MethodDefinition') name = keyName(parent.key);
      else if (parent?.type === 'AssignmentExpression') {
        if (parent.left?.type === 'Identifier') name = parent.left.name;
        else if (parent.left?.type === 'MemberExpression') name = keyName(parent.left.property);
      }
    }
    if (name) parts.push(name);
  }
  return parts.length ? parts.join('>') : '<module>';
}

function calleeName(call) {
  const c = call.callee;
  if (!c) return '';
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property?.type === 'Identifier') return c.property.name;
  return '';
}

/** 单个文件扫描：返回 A/B/C 三腿的原始命中。 */
function scanFile(root, file) {
  const rel = relOf(root, file);
  const src = readFileSync(file, 'utf8');
  let tree;
  try {
    tree = parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true });
  } catch (e) {
    return { rel, parseError: e.message, legA: [], legB: [], legC: [] };
  }
  // 本文件 const 字符串（模板字面量展开 vendor 路径用：如 MONACO_BASE = '/vendor/monaco/vs'）。
  const constStrings = new Map();
  walkAst(tree, (node) => {
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier'
      && node.init?.type === 'Literal' && typeof node.init.value === 'string') {
      constStrings.set(node.id.name, node.init.value);
    }
  });
  const legA = [];
  const legB = [];
  const legC = [];
  const seenA = new Set();
  const seenB = new Set();
  const seenC = new Set();
  const lineOf = (node) => (node.loc ? node.loc.start.line : 1);
  const addVendor = (node, text) => {
    VENDOR_PATH_RE.lastIndex = 0;
    let m;
    while ((m = VENDOR_PATH_RE.exec(text))) {
      const asset = m[0].replace(/^\/+/, '');
      const key = `${rel}|${lineOf(node)}|${asset}`;
      if (seenB.has(key)) continue;
      seenB.add(key);
      legB.push({ file: rel, line: lineOf(node), asset });
    }
  };
  const addLegCWithFn = (node, ancestors, text) => {
    for (const pattern of LEGC_PATTERNS) {
      if (!text.includes(pattern)) continue;
      const fn = scopePath(ancestors);
      const key = `${rel}|${fn}|${pattern}`;
      const lineKey = `${rel}|${lineOf(node)}|${pattern}`;
      if (seenC.has(lineKey)) continue;
      seenC.add(lineKey);
      legC.push({ file: rel, line: lineOf(node), fn, pattern });
    }
  };
  const resolveTemplate = (node) => {
    let out = '';
    for (let i = 0; i < node.quasis.length; i++) {
      const quasi = node.quasis[i];
      out += typeof quasi.value.cooked === 'string' ? quasi.value.cooked : quasi.value.raw;
      if (i < node.expressions.length) {
        const expr = node.expressions[i];
        if (expr?.type === 'Identifier' && constStrings.has(expr.name)) out += constStrings.get(expr.name);
        else if (expr?.type === 'Literal' && typeof expr.value === 'string') out += expr.value;
        else out += '\u00a7';
      }
    }
    return out;
  };

  walkAst(tree, (node, ancestors) => {
    if (!INFRA_FILES.has(rel)) {
      if (node.type === 'CallExpression') {
        const callee = calleeName(node);
        if (TICKET_CALLEES.has(callee)) {
          const fn = scopePath(ancestors);
          const key = `${rel}|${lineOf(node)}|${fn}|${callee}`;
          if (!seenA.has(key)) {
            seenA.add(key);
            legA.push({ file: rel, line: lineOf(node), fn, callee });
          }
        }
      }
      if (rel !== 'js/nfTicket.js') {
        if (node.type === 'Literal' && typeof node.value === 'string') {
          addLegCWithFn(node, ancestors, node.value);
          addVendor(node, node.value);
        } else if (node.type === 'TemplateLiteral') {
          const resolved = resolveTemplate(node);
          addLegCWithFn(node, ancestors, resolved);
          addVendor(node, resolved);
        }
      }
    } else if (node.type === 'Literal' && typeof node.value === 'string') {
      // 基础设施文件仍参与 vendor 口径（当前零命中；保持判据一致）。
      addVendor(node, node.value);
    } else if (node.type === 'TemplateLiteral') {
      addVendor(node, resolveTemplate(node));
    }
  });
  return { rel, parseError: null, legA, legB, legC };
}

/** 读取豁免台账（JSON）。 */
export function loadExemptions(root) {
  const p = join(root, ...EXEMPTIONS_REL.split('/'));
  if (!existsSync(p)) return { error: `缺少豁免台账：${EXEMPTIONS_REL}`, legA: [], legC: [] };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    return {
      legA: Array.isArray(raw.legA) ? raw.legA : [],
      legC: Array.isArray(raw.legC) ? raw.legC : [],
    };
  } catch (e) {
    return { error: `豁免台账 JSON 解析失败：${e.message}`, legA: [], legC: [] };
  }
}

/** 完整审计（纯函数，CLI 与单测共用）。 */
export function audit({ root = DEFAULT_ROOT, exemptions = null, vendorOwners = VENDOR_OWNERS } = {}) {
  const errors = [];
  const files = listJsFiles(root);
  if (!files.length) errors.push(`扫描面为空：${WEB_JS_REL} 下没有 .js 文件（root=${root}）`);
  const sitesA = [];
  const sitesB = [];
  const sitesC = [];
  for (const file of files) {
    const res = scanFile(root, file);
    if (res.parseError) {
      errors.push(`${res.rel}: 无法解析（${res.parseError}）`);
      continue;
    }
    sitesA.push(...res.legA);
    sitesB.push(...res.legB);
    sitesC.push(...res.legC);
  }

  const reg = exemptions || loadExemptions(root);
  if (reg.error) errors.push(reg.error);

  // ── 腿 A：取字节直连登记 ────────────────────────────────────────────────
  const legAKey = (e) => `${e.file}|${e.fn}|${e.callee}`;
  const legAMap = new Map();
  for (const e of reg.legA) {
    if (!e || typeof e.file !== 'string' || typeof e.fn !== 'string' || typeof e.callee !== 'string') {
      errors.push(`legA 豁免条目形状不合法（需 file/fn/callee/category/reason）：${JSON.stringify(e)}`);
      continue;
    }
    if (!CATEGORIES.has(e.category)) {
      errors.push(`legA 豁免类别不合法：${legAKey(e)} category=${JSON.stringify(e.category)}（允许：${[...CATEGORIES].join('/')}）`);
    }
    if (typeof e.reason !== 'string' || !e.reason.trim()) {
      errors.push(`legA 豁免缺理由：${legAKey(e)}`);
    }
    const key = legAKey(e);
    if (legAMap.has(key)) errors.push(`legA 豁免重复登记：${key}`);
    legAMap.set(key, e);
  }
  const hitA = new Set();
  for (const s of sitesA) {
    const key = legAKey(s);
    if (legAMap.has(key)) { hitA.add(key); continue; }
    errors.push(`未登记的取字节直连：${s.file}:${s.line} 调 ${s.callee}()（作用域 ${s.fn}）——走账本/内容寻址单点，或登记到 ${EXEMPTIONS_REL}`);
  }
  for (const key of legAMap.keys()) {
    if (!hitA.has(key)) errors.push(`陈旧豁免（legA）：${key} 在源码中已无对应调用点——从 ${EXEMPTIONS_REL} 删除`);
  }

  // ── 腿 B：vendor 资产单一装载点 ──────────────────────────────────────────
  const byAsset = new Map();
  for (const s of sitesB) {
    if (!byAsset.has(s.asset)) byAsset.set(s.asset, []);
    byAsset.get(s.asset).push(s);
  }
  for (const [asset, occs] of byAsset) {
    const regEntry = Object.prototype.hasOwnProperty.call(vendorOwners, asset) ? vendorOwners[asset] : null;
    if (!regEntry) {
      for (const o of occs) {
        errors.push(`vendor 资产未登记单一装载点：${asset}（${o.file}:${o.line}）——在 check-dupe-fetch.mjs 的 VENDOR_OWNERS 登记唯一 owner`);
      }
      continue;
    }
    for (const o of occs) {
      if (o.file !== regEntry.owner) {
        errors.push(`vendor 资产重复装载：${asset} 被第二个文件引用 ${o.file}:${o.line}（唯一 owner = ${regEntry.owner}）`);
      }
    }
  }
  for (const [asset, entry] of Object.entries(vendorOwners)) {
    const occs = byAsset.get(asset) || [];
    if (!occs.length) {
      errors.push(`陈旧登记（VENDOR_OWNERS）：${asset} 在所有 JS 中零命中（owner ${entry.owner}）`);
    } else if (!occs.some((o) => o.file === entry.owner)) {
      errors.push(`陈旧登记（VENDOR_OWNERS）：${asset} 在登记的 owner ${entry.owner} 里零命中`);
    }
  }

  // ── 腿 C：手拼 URL 字面量 ────────────────────────────────────────────────
  const legCKey = (e) => `${e.file}|${e.fn}|${e.match}`;
  const legCMap = new Map();
  for (const e of reg.legC) {
    if (!e || typeof e.file !== 'string' || typeof e.fn !== 'string' || typeof e.match !== 'string') {
      errors.push(`legC 豁免条目形状不合法（需 file/fn/match/reason）：${JSON.stringify(e)}`);
      continue;
    }
    if (!LEGC_PATTERNS.includes(e.match)) {
      errors.push(`legC 豁免 match 不合法：${legCKey(e)}（允许：${LEGC_PATTERNS.join(' / ')}）`);
    }
    if (typeof e.reason !== 'string' || !e.reason.trim()) errors.push(`legC 豁免缺理由：${legCKey(e)}`);
    const key = legCKey(e);
    if (legCMap.has(key)) errors.push(`legC 豁免重复登记：${key}`);
    legCMap.set(key, e);
  }
  const hitC = new Set();
  for (const s of sitesC) {
    const key = `${s.file}|${s.fn}|${s.pattern}`;
    if (legCMap.has(key)) { hitC.add(key); continue; }
    errors.push(`未登记的 URL 字面量：${s.file}:${s.line} 出现 "${s.pattern}"（作用域 ${s.fn}）——URL 拼装单源 = js/nfTicket.js，或登记到 ${EXEMPTIONS_REL} 的 legC`);
  }
  for (const key of legCMap.keys()) {
    if (!hitC.has(key)) errors.push(`陈旧豁免（legC）：${key} 在源码中已无对应命中`);
  }

  return {
    ok: errors.length === 0,
    errors,
    sitesA,
    sitesB,
    sitesC,
    registeredA: hitA.size,
    registeredC: hitC.size,
    filesScanned: files.length,
  };
}

function main() {
  const args = process.argv.slice(2);
  const rootArg = args.find((a) => a.startsWith('--root='));
  const root = rootArg ? resolve(rootArg.slice('--root='.length)) : DEFAULT_ROOT;
  const list = args.includes('--list');
  const res = audit({ root });
  if (list) {
    console.log('── legA：取字节/铸票直连 ──');
    for (const s of res.sitesA) console.log(`  ${s.file}:${s.line} ${s.callee} @ ${s.fn}`);
    console.log('── legB：vendor 资产引用 ──');
    for (const s of res.sitesB) console.log(`  ${s.file}:${s.line} ${s.asset}`);
    console.log('── legC：手拼 URL 字面量 ──');
    for (const s of res.sitesC) console.log(`  ${s.file}:${s.line} ${s.pattern} @ ${s.fn}`);
  }
  for (const err of res.errors) console.error(`FAIL ${err}`);
  console.log(`check-dupe-fetch: files=${res.filesScanned} legA=${res.sitesA.length}(registered ${res.registeredA}) legB=${res.sitesB.length} legC=${res.sitesC.length}(registered ${res.registeredC}) errors=${res.errors.length}`);
  if (res.ok) console.log('check-dupe-fetch: GREEN');
  return res.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
