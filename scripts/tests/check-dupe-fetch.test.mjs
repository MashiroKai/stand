// 自测：scripts/check-dupe-fetch.mjs（同资源重复拉取静态门）
// 判据必须两条腿都走：真脚本 + 临时夹具根（--root）。造一处反模式 ⇒ 红；
// 原样夹具 ⇒ 绿；陈旧豁免 / 陈旧 vendor 登记 ⇒ 红；真仓当前树 ⇒ 绿。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VENDOR_OWNERS } from '../check-dupe-fetch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = join(REPO, 'scripts', 'check-dupe-fetch.mjs');

const FILES = {
  'js/nfTicket.js': [
    'export function ticketUrl(p) { return mintTickets([p]); }',
    'function mintTickets(paths) { return paths.join(","); }',
    '',
  ].join('\n'),
  'js/vendorQr.js': [
    'export function ensureVendorQr() {',
    '  const s = document.createElement("script");',
    '  s.src = "/vendor/qrcode.js";',
    '  return s;',
    '}',
    '',
  ].join('\n'),
  'js/fav.js': [
    '// 注释里写 ticketUrl(x) 不算调用（AST 不看注释）',
    'export async function probe(p) { return ticketUrl(p); }',
    'export async function thumb(p) { return contentAddressedUrl(p, 160); }',
    '',
  ].join('\n'),
  'js/detect.js': [
    'export function hint(url) {',
    '  return `<script>if (url.indexOf("/api/nf-file?path=") >= 0) {}</script>`;',
    '}',
    '',
  ].join('\n'),
};

function exemptions(overrides = {}) {
  return JSON.stringify({
    version: 1,
    legA: [
      { file: 'js/fav.js', fn: 'probe', callee: 'ticketUrl', category: 'probe', reason: 'fixture' },
      { file: 'js/fav.js', fn: 'thumb', callee: 'contentAddressedUrl', category: 'content-addressed', reason: 'fixture' },
    ],
    legC: [
      { file: 'js/detect.js', fn: 'hint', match: 'api/nf-file?path=', reason: 'fixture detection' },
    ],
    ...overrides,
  }, null, 2);
}

function makeFixture(mutate = null) {
  const dir = mkdtempSync(join(tmpdir(), 'dupe-fetch-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'src', 'main', 'resources', 'web', 'js'), { recursive: true });
  for (const [rel, body] of Object.entries(FILES)) {
    writeFileSync(join(dir, 'src', 'main', 'resources', 'web', ...rel.split('/')), body);
  }
  // 真 VENDOR_OWNERS 的其余条目在夹具里各有一份 owner 桩引用（否则陈旧登记判据会红）。
  const ownerStubs = new Map();
  let stubIdx = 0;
  for (const [asset, entry] of Object.entries(VENDOR_OWNERS)) {
    const ownerRel = entry.owner;
    if (FILES[ownerRel] && FILES[ownerRel].includes(`/${asset}`)) continue;
    ownerStubs.set(ownerRel, (ownerStubs.get(ownerRel) || '') + `const _vendorStub${stubIdx++} = "/${asset}";\n`);
  }
  for (const [ownerRel, body] of ownerStubs) {
    const full = join(dir, 'src', 'main', 'resources', 'web', ...ownerRel.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, (FILES[ownerRel] || '') + body);
  }
  writeFileSync(join(dir, 'scripts', 'check-dupe-fetch.exemptions.json'), exemptions());
  if (mutate) mutate(dir);
  return dir;
}

function runGate(root) {
  const args = [GATE];
  if (root) args.push(`--root=${root}`);
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function edit(root, rel, from, to) {
  const p = join(root, 'src', 'main', 'resources', 'web', ...rel.split('/'));
  const src = FILES[rel];
  assert.ok(src.includes(from), `fixture anchor missing: ${rel}: ${from}`);
  writeFileSync(p, src.replace(from, to));
}

test('原样夹具：闸绿（exit 0）', () => {
  const dir = makeFixture();
  try {
    const r = runGate(dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /GREEN/);
    assert.match(r.out, /legA=2\(registered 2\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('腿 A 负控：新增未登记的 ticket 助手直连 ⇒ 红', () => {
  const dir = makeFixture((root) => {
    writeFileSync(join(root, 'src', 'main', 'resources', 'web', 'js', 'fav.js'),
      `${FILES['js/fav.js']}export async function peek(p) { return queuedTicketUrl(p); }\n`);
  });
  try {
    const r = runGate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /未登记的取字节直连：js\/fav\.js:\d+ 调 queuedTicketUrl\(\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('腿 A 负控：登记了但调用点已删 ⇒ 陈旧豁免红', () => {
  const dir = makeFixture((root) => {
    edit(root, 'js/fav.js', 'export async function thumb(p) { return contentAddressedUrl(p, 160); }', '');
  });
  try {
    const r = runGate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /陈旧豁免（legA）：js\/fav\.js\|thumb\|contentAddressedUrl/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('腿 A 负控：豁免类别不在白名单 ⇒ 红', () => {
  const dir = makeFixture((root) => {
    writeFileSync(join(root, 'scripts', 'check-dupe-fetch.exemptions.json'), JSON.stringify({
      version: 1,
      legA: [
        { file: 'js/fav.js', fn: 'probe', callee: 'ticketUrl', category: 'whatever', reason: 'x' },
        { file: 'js/fav.js', fn: 'thumb', callee: 'contentAddressedUrl', category: 'content-addressed', reason: 'x' },
      ],
      legC: [{ file: 'js/detect.js', fn: 'hint', match: 'api/nf-file?path=', reason: 'x' }],
    }));
  });
  try {
    const r = runGate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /类别不合法/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('腿 B 负控：同一 vendor 资产被第二个文件装载 ⇒ 红', () => {
  const dir = makeFixture((root) => {
    edit(root, 'js/fav.js',
      'export async function thumb(p) { return contentAddressedUrl(p, 160); }',
      'export async function thumb(p) { const s = "/vendor/qrcode.js"; return contentAddressedUrl(p, 160) + s; }');
  });
  try {
    const r = runGate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /vendor 资产重复装载：vendor\/qrcode\.js 被第二个文件引用 js\/fav\.js:\d+/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('腿 B 负控：新 vendor 资产未登记 owner ⇒ 红', () => {
  const dir = makeFixture((root) => {
    edit(root, 'js/vendorQr.js', 's.src = "/vendor/qrcode.js";',
      's.src = "/vendor/qrcode.js"; const t = "/vendor/newlib.min.js"; void t;');
  });
  try {
    const r = runGate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /vendor 资产未登记单一装载点：vendor\/newlib\.min\.js/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('腿 B 负控：VENDOR_OWNERS 登记的资产已无引用 ⇒ 陈旧登记红', () => {
  const dir = makeFixture((root) => {
    edit(root, 'js/vendorQr.js', 's.src = "/vendor/qrcode.js";', '');
  });
  try {
    const r = runGate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /陈旧登记（VENDOR_OWNERS）：vendor\/qrcode\.js/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('腿 C 负控：手拼 /api/nf-file?path= 字面量未登记 ⇒ 红', () => {
  const dir = makeFixture((root) => {
    edit(root, 'js/fav.js',
      'export async function thumb(p) { return contentAddressedUrl(p, 160); }',
      'export async function thumb(p) { const u = "/api/nf-file?path=" + p; return contentAddressedUrl(p, 160) + u; }');
  });
  try {
    const r = runGate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /未登记的 URL 字面量：js\/fav\.js:\d+/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('真仓当前树：闸绿（exit 0）', () => {
  const r = runGate(null);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /GREEN/);
});
