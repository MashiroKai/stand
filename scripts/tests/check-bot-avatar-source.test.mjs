import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runBotAvatarAudit } from '../check-bot-avatar-source.mjs';

const SURFACES = [
  'src/main/resources/web/js/botMode.js',
  'src/main/resources/web/js/messages.js',
  'src/main/resources/web/js/components/botIdentityPill.js',
  'src/main/resources/web/js/contacts.js',
  'src/main/resources/web/js/forwardPicker.js',
  'src/main/resources/web/js/botComplete.js',
  'src/main/resources/web/js/utils.js',
  'src/main/resources/web/js/usageDashboard.js',
];

function compliantFixture() {
  const files = {
    'design-language/references/frontend/dynamic-avatar-spec.md':
      '# 动态头像\n静态形象\nresolveBotAvatar\n展示面\n',
    'src/main/resources/web/js/botAvatar.js': [
      "export function resolveBotAvatar(bot, opts = {}) { const mode = opts.mode || 'auto'; if (opts.onSettled) opts.onSettled(bot); return mode; }",
      'export function syncPetAvatars() {}',
      "const modes = ['static', 'animated', 'auto'];",
      'const u = petStaticUrl(botId) + petSheetUrl(botId);',
      'const p = fetchBotPet(botId);',
    ].join('\n'),
    'src/main/resources/web/js/botAvatarMark.js': 'export function renderBotAvatarSvg(av) { return av; }\n',
    'src/main/resources/web/js/petAssets.js': [
      "export function petStaticUrl(id, v) { return `/api/bots/${id}/pet/static.png?v=${v}`; }",
      'export function probePetStaticShared(url) { return url; }',
      'export function fetchBotPet(id) { return id; }',
    ].join('\n'),
    'src/main/scala/nebflow/core/BotStore.scala':
      'object BotPetConfig { val ServedFiles: Set[String] = Set("sheet.png", "static.png") }\n// writeBotPetStatic\n',
    'src/main/scala/nebflow/gateway/BotRoutes.scala':
      'path("bots" / botId / "pet" / "static.png") { put { PUT -> Root / "bots" / botId / "pet" / "static.png" } }\n',
    'plugins/pet-creator/scripts/pet_sheet.py': 'OUT_STATIC = "static.png"\n',
    'plugins/pet-creator/scripts/pet_apply.py':
      "SHEET_ROUTE = '/pet/static.png'\ndef read_static(p):\n    return p\n",
  };
  for (const rel of SURFACES) {
    files[rel] = [
      "import { resolveBotAvatar } from './botAvatar.js';",
      "resolveBotAvatar({}, { mode: 'auto', size: 40, surface: 'fixture' });",
    ].join('\n');
  }
  return files;
}

function makeTempFixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-avatar-audit-'));
  const files = { ...compliantFixture(), ...overrides };
  for (const [rel, content] of Object.entries(files)) {
    if (content === null) continue; // null = 刻意不写这个文件
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return dir;
}

function withFixture(overrides, fn) {
  const dir = makeTempFixture(overrides);
  try {
    fn(runBotAvatarAudit(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('check-bot-avatar-source: real repository passes', () => {
  const res = runBotAvatarAudit();
  assert.equal(res.ok, true, `Expected real repo to pass, got: ${res.errors.join('; ')}`);
  assert.ok(res.checkedFiles > 50);
});

test('check-bot-avatar-source: compliant fixture passes', () => {
  withFixture({}, (res) => {
    assert.equal(res.ok, true, `Unexpected errors: ${res.errors.join('; ')}`);
  });
});

test('check-bot-avatar-source: blocks legacy entry points & deleted petAvatar.js', () => {
  withFixture({
    'src/main/resources/web/js/petAvatar.js': 'export function attachPetAvatar() {}\n',
    'src/main/resources/web/js/contacts.js':
      "import { resolveBotAvatar } from './botAvatar.js';\nrenderBotAvatarNode({}); resolveBotAvatar({});\n",
    'src/main/resources/web/js/messages.js':
      "import { resolveBotAvatar } from './botAvatar.js';\nattachPetAvatar(); resolveBotAvatar({});\n",
  }, (res) => {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('petAvatar.js') && e.includes('必须删除')));
    assert.ok(res.errors.some((e) => e.includes('renderBotAvatarNode')));
    assert.ok(res.errors.some((e) => e.includes('attachPetAvatar')));
  });
});

test('check-bot-avatar-source: blocks surfaces bypassing the resolver', () => {
  withFixture({
    'src/main/resources/web/js/contacts.js': [
      "import { resolveBotAvatar } from './botAvatar.js';",
      "const img = '<img class=\"bot-avatar-img\">';",
      'petStaticUrl(id); petSheetUrl(id);',
      "const u = '/pet/static.png';",
      'renderBotAvatarSvg(av);',
      'resolveBotAvatar({});',
    ].join('\n'),
  }, (res) => {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('bot-avatar-img')));
    assert.ok(res.errors.some((e) => e.includes('petStaticUrl')));
    assert.ok(res.errors.some((e) => e.includes('禁止手拼 pet 资源 URL 字面量')));
    assert.ok(res.errors.some((e) => e.includes('renderBotAvatarSvg')));
  });
});

test('check-bot-avatar-source: key surfaces must import and call resolveBotAvatar', () => {
  withFixture({
    'src/main/resources/web/js/forwardPicker.js': 'export function renderTargetAvatar() { return null; }\n',
  }, (res) => {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('forwardPicker.js') && e.includes('resolveBotAvatar')));
  });
});

test('check-bot-avatar-source: blocks keepImgFallback reintroduction (2026-12-21 统一口径批)', () => {
  withFixture({
    'src/main/resources/web/js/botMode.js': [
      "import { resolveBotAvatar } from './botAvatar.js';",
      "resolveBotAvatar({}, { mode: 'static', keepImgFallback: true });",
    ].join('\n'),
  }, (res) => {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('keepImgFallback')));
  });
});

test('check-bot-avatar-source: blocks first-letter fallback on Bot avatar', () => {
  withFixture({
    'src/main/resources/web/js/utils.js': [
      "import { resolveBotAvatar } from './botAvatar.js';",
      "const fb = 'bot-mention-avatar-fallback';",
      'resolveBotAvatar({});',
    ].join('\n'),
  }, (res) => {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Bot 头像不回落首字母')));
  });
});

test('check-bot-avatar-source: entityAvatar.js is a compliant exit only when it calls resolveBotAvatar', () => {
  withFixture({
    'src/main/resources/web/js/components/entityAvatar.js': [
      "import { resolveBotAvatar } from '../botAvatar.js';",
      "export function renderBotEntityAvatar(bot, size) { return resolveBotAvatar(bot, { mode: 'static', size }); }",
    ].join('\n'),
  }, (res) => {
    assert.equal(res.ok, true, `Compliant entityAvatar wrapper should pass: ${res.errors.join('; ')}`);
  });
  withFixture({
    'src/main/resources/web/js/components/entityAvatar.js': [
      "import { petSheetUrl } from '../petAssets.js';",
      'export function renderBotEntityAvatar(bot) { return `<img class="bot-avatar-img" src="${petSheetUrl(bot.id)}">`; }',
    ].join('\n'),
  }, (res) => {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('entityAvatar.js') && e.includes('resolveBotAvatar')));
    assert.ok(res.errors.some((e) => e.includes('entityAvatar.js') && e.includes('bot-avatar-img')));
  });
});

test('check-bot-avatar-source: enforces static.png contract in engine and plugin', () => {
  withFixture({
    'src/main/scala/nebflow/core/BotStore.scala': 'object BotPetConfig { val ServedFiles = Set("sheet.png") }\n',
    'src/main/scala/nebflow/gateway/BotRoutes.scala': 'path("bots") { get { } }\n',
    'plugins/pet-creator/scripts/pet_sheet.py': 'OUT_SHEET = "sheet.png"\n',
    'plugins/pet-creator/scripts/pet_apply.py': "SHEET_ROUTE = '/pet/sheet.png'\n",
  }, (res) => {
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('BotStore.scala') && e.includes('static.png')));
    assert.ok(res.errors.some((e) => e.includes('BotRoutes.scala') && e.includes('static.png')));
    assert.ok(res.errors.some((e) => e.includes('pet_sheet.py')));
    assert.ok(res.errors.some((e) => e.includes('pet_apply.py')));
  });
});
