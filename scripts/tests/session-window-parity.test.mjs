// 会话窗对齐与回执卡头像批（feat/session-window-parity-20261219）静态钉子。
// 锁住：四类实体头像统一管线、回执卡四类头像（含历史现查补显）与设备跳转键、
// 设备/好友/群会话窗以 Bot 窗为组件的复用面、代发消息 footer 的 Bot 头像路径、
// 后端 senderBot 落库/透传与规范登记。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('entityAvatar.js：四类实体头像统一管线，Bot 头像单出口', () => {
  const s = read('src/main/resources/web/js/components/entityAvatar.js');
  for (const name of [
    'renderEntityAvatarNode', 'renderEntityAvatar', 'lookupEntity',
    'hydrateEntityAvatar', 'renderBotEntityAvatar', 'renderBotEntityPill',
  ]) {
    assert.match(s, new RegExp(`export (async )?(function|const) ${name}\\b`), `missing export ${name}`);
  }
  for (const kind of ['friend', 'group', 'device', 'bot']) {
    assert.ok(s.includes(`'${kind}'`) || s.includes(`"${kind}"`), `missing kind ${kind}`);
  }
  // 设备：有自定义头像用头像，否则设备类型图标（deviceAvatarEl），不回落首字母。
  assert.match(s, /deviceAvatarEl/);
  // 好友：头像元素；无头像才回落首字母。
  assert.match(s, /createAvatarElement/);
  // 群：成员九宫格（无成员回落群名首字母）。
  assert.match(s, /groupAvatarGrid/);
  // Bot 入口复用 Bot 身份组件，不做改名/宠物本体渲染。
  // （列车 20261220e 适配：基座已把 renderBotAvatarNode 收编为唯一解析器
  //   resolveBotAvatar（botAvatar.js）——单出口语义不变，换名。）
  assert.match(s, /resolveBotAvatar/);
  assert.match(s, /createBotIdentityPill/);
  assert.doesNotMatch(s, /petAvatar|petAssets/);
});

test('handoffCards.js：四类回执头像统一 36px，历史现查补显，设备跳转键', () => {
  const s = read('src/main/resources/web/js/handoffCards.js');
  assert.match(s, /RECEIPT_AVATAR_SIZE\s*=\s*36/);
  assert.match(s, /renderEntityAvatar\(/);
  assert.match(s, /hydrateEntityAvatar\(/);
  assert.match(s, /renderBotEntityPill\(/);
  assert.doesNotMatch(s, /nf-hr-avatar-fallback/);
  // 跳转键覆盖 device（打开设备面板），文案与行为落地。
  assert.match(s, /打开设备 →/);
  assert.match(s, /kind === 'device' && targetId/);
  assert.match(s, /openDeviceChat/);
});

test('messages.js：设备/好友/群窗沿用 Bot 窗行与页眉组件，头像点击开资料面板', () => {
  const s = read('src/main/resources/web/js/messages.js');
  assert.match(s, /renderEntityAvatarNode\('device', /);
  assert.match(s, /bindClickableAvatar/);
  assert.match(s, /openDeviceProfile/);
  assert.match(s, /openFriendProfile/);
  assert.match(s, /const openNameProfile\s*=/);
  assert.match(s, /kind === 'device'\s*\?\s*\(\)\s*=>/);
  // footer：Agent 代发消息使用代发 Bot 身份件（真实头像，无头像走 Bot 身份标识）。
  assert.match(s, /renderBotEntityPill\(/);
  assert.match(s, /deviceSenderBotOf/);
  assert.match(s, /senderBot:/);
  // 消息行/气泡走共享 messageRow 单点（Bot 窗同一路径）。
  assert.match(s, /messageRow\(/);
  assert.doesNotMatch(s, /nf-hr-avatar-fallback/);
});

test('profileFace.js：设备资料面板与 Bot/好友/群同一卡壳，入口可开设备资料', () => {
  const s = read('src/main/resources/web/js/profileFace.js');
  assert.match(s, /export async function openDeviceProfile/);
  assert.match(s, /device-profile/);
  assert.match(s, /renderEntityAvatar\('device'/);
  assert.match(s, /openDeviceChat/);
  assert.match(s, /convScopeForCurrent/);
});

test('localStore.js：设备会话消息落盘保留 senderBot', () => {
  const s = read('src/main/resources/web/js/localStore.js');
  assert.match(s, /senderBot/);
});

test('后端：Dropbox 消息携带 senderBotId/senderBotName 并透传 wire/ledger', () => {
  const models = read('src/main/scala/nebflow/shared/DropboxModels.scala');
  assert.match(models, /senderBotId/);
  assert.match(models, /senderBotName/);
  assert.ok(models.includes('"senderBotId"') && models.includes('"senderBotName"'));
  const port = read('src/main/scala/nebflow/core/ports.scala');
  assert.match(port, /senderBot: Option\[SenderBotIdentity\]\s*=\s*None/);
  const svc = read('src/main/scala/nebflow/dropbox/DropboxService.scala');
  assert.match(svc, /senderBotJson/);
  assert.match(svc, /handleIncomingText/);
  const tool = read('src/main/scala/nebflow/core/tools/FriendMessageTool.scala');
  assert.match(tool, /senderBotOf\(ctx\)/);
  assert.match(tool, /OriginAgent/);
  // 群回执补 memberCount，设备回执补 platform。
  assert.match(tool, /memberCount/);
  assert.match(tool, /"platform"/);
});

test('规范登记：会话窗对齐规范落地、目录登记与 profile-card 表登记 device-profile', () => {
  const spec = read('design-language/references/frontend/session-window-parity-spec.md');
  assert.match(spec, /^---\n[\s\S]*type:\s*/m);
  assert.match(spec, /status:\s*/);
  assert.match(spec, /\[\[[^\]]+\]\]/);
  for (const word of ['Bot', '好友', '群', '设备', '回执', '代发']) {
    assert.ok(spec.includes(word), `spec missing ${word}`);
  }
  const readme = read('design-language/README.md');
  assert.match(readme, /session-window-parity-spec\.md/);
  const pcs = read('design-language/references/frontend/profile-card-standard.md');
  assert.match(pcs, /device-profile/);
  const gate = read('scripts/check-profile-card-standard.mjs');
  assert.match(gate, /'device-profile'/);
});

test('样式：移除旧首字母渐变回落，实体头像槽统一尺寸圆角走设计令牌', () => {
  const botCss = read('src/main/resources/web/css/botMode.css');
  assert.doesNotMatch(botCss, /nf-hr-avatar-fallback/);
  assert.match(botCss, /nf-hr-avatar-slot/);
  const friendCss = read('src/main/resources/web/css/friends.css');
  assert.match(friendCss, /\.entity-avatar/);
  assert.match(friendCss, /\.fm-avatar-device/);
});
