// 自测：check-dead-copy-keys.mjs（死文案键门）
// 两条腿都走：留一个没人引用的键 ⇒ 红；把它删掉 ⇒ 绿。另加三条判据本身的边界
// （单侧遗留、动态拼装覆盖、白名单位点失效），确保门不会因为「白名单写宽了」而失明。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDeadCopyKeyAudit } from '../check-dead-copy-keys.mjs';

function locale(entries) {
  return 'export default {\n' + entries.map(([k, v]) => `  '${k}': '${v}',`).join('\n') + '\n};\n';
}

function fixture({ zh, en, code, extraFiles = {} }) {
  const root = mkdtempSync(join(tmpdir(), 'dck-'));
  mkdirSync(join(root, 'src/main/resources/web/js/locales'), { recursive: true });
  writeFileSync(join(root, 'src/main/resources/web/js/locales/zh-CN.js'), locale(zh));
  writeFileSync(join(root, 'src/main/resources/web/js/locales/en.js'), locale(en));
  if (code) writeFileSync(join(root, 'src/main/resources/web/js/panel.js'), code);
  for (const [rel, body] of Object.entries(extraFiles)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

const CODE_OK = "import { t } from './i18n.js';\nexport const label = () => t('panel.used');\n";

test('零消费键 ⇒ 红；删掉它 ⇒ 绿（两次读数）', async () => {
  const pairs = [['panel.used', 'Used'], ['panel.dead', 'Dead copy nobody renders']];
  const root = fixture({ zh: pairs, en: pairs, code: CODE_OK });
  try {
    const before = await runDeadCopyKeyAudit(root, { dynamicKeys: [] });
    assert.equal(before.ok, false);
    assert.deepEqual(before.dead.map((d) => d.key), ['panel.dead']);

    writeFileSync(join(root, 'src/main/resources/web/js/locales/zh-CN.js'), locale([pairs[0]]));
    writeFileSync(join(root, 'src/main/resources/web/js/locales/en.js'), locale([pairs[0]]));
    const after = await runDeadCopyKeyAudit(root, { dynamicKeys: [] });
    assert.deepEqual(after.dead, []);
    assert.equal(after.ok, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('只在 en 里留着的键也算残留（并集判定，单侧遗留不许漏）', async () => {
  const root = fixture({ zh: [['panel.used', 'Used']], en: [['panel.used', 'Used'], ['panel.enOnly', 'EN only']], code: CODE_OK });
  try {
    const res = await runDeadCopyKeyAudit(root, { dynamicKeys: [] });
    assert.equal(res.ok, false);
    assert.deepEqual(res.dead.map((d) => d.key), ['panel.enOnly']);
    assert.equal(res.dead[0].zhLine, null);
    assert.equal(typeof res.dead[0].enLine, 'number');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('动态拼装白名单：前缀 + 枚举尾段覆盖即不算残留', async () => {
  const pairs = [['tier.low', 'Low'], ['tier.high', 'High']];
  const root = fixture({
    zh: pairs, en: pairs,
    code: "import { t } from './i18n.js';\nexport const label = (tier) => t(`tier.${tier}`);\n",
  });
  try {
    const dynamicKeys = [{ prefix: 'tier.', file: 'src/main/resources/web/js/panel.js', tails: ['low', 'high'], reason: '档位枚举' }];
    assert.equal((await runDeadCopyKeyAudit(root, { dynamicKeys })).ok, true);

    // 闭集外的尾段不受白名单保护 ⇒ 仍判红（白名单不许变成整段免死）
    const widened = [['tier.low', 'Low'], ['tier.high', 'High'], ['tier.ultra', 'Ultra']];
    writeFileSync(join(root, 'src/main/resources/web/js/locales/zh-CN.js'), locale(widened));
    writeFileSync(join(root, 'src/main/resources/web/js/locales/en.js'), locale(widened));
    const res = await runDeadCopyKeyAudit(root, { dynamicKeys });
    assert.equal(res.ok, false);
    assert.deepEqual(res.dead.map((d) => d.key), ['tier.ultra']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('白名单位点失效（文件搬走/已不含前缀）⇒ 红，不许静默免死', async () => {
  const pairs = [['tier.low', 'Low']];
  const root = fixture({
    zh: pairs, en: pairs,
    code: "import { t } from './i18n.js';\nexport const label = (x) => t(`tier.${x}`);\n",
  });
  try {
    // ① 文件不在 ⇒ 红
    const gone = [{ prefix: 'tier.', file: 'src/main/resources/web/js/gone.js', reason: '陈旧位点' }];
    assert.match((await runDeadCopyKeyAudit(root, { dynamicKeys: gone })).siteProblems.join('\n'),
      /动态白名单位置文件不存在：src\/main\/resources\/web\/js\/gone\.js/);
    // ② 文件在、但已不含该前缀 ⇒ 红
    const stale = [{ prefix: 'switch.', file: 'src/main/resources/web/js/panel.js', reason: '陈旧位点' }];
    assert.match((await runDeadCopyKeyAudit(root, { dynamicKeys: stale })).siteProblems.join('\n'),
      /已不含 switch\./);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('只在 tests/ 里被引用的键 = 旧断言在册（提示，不判红）', async () => {
  const pairs = [['panel.used', 'Used'], ['panel.pinned', 'Pinned by a spec']];
  const root = fixture({
    zh: pairs, en: pairs, code: CODE_OK,
    extraFiles: { 'tests/panel.spec.mjs': "check('panel.pinned');\n" },
  });
  try {
    const res = await runDeadCopyKeyAudit(root, { dynamicKeys: [] });
    assert.equal(res.ok, true);
    assert.deepEqual(res.testOnly.map((d) => d.key), ['panel.pinned']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
