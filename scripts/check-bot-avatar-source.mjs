#!/usr/bin/env node
// check-bot-avatar-source.mjs — Bot 头像统一解析器门禁（2026-12-19 作者令：动态头像统一）。
//
// 规范正文：design-language/references/frontend/dynamic-avatar-spec.md
// 运行期断言：tests/bot-avatar-resolve.spec.mjs（真 Chromium：静态形象地址可取、版本变缓存失效）。
//
// 静态扫描断言（exit 1 = 红）：
//   1. 唯一解析器 `src/main/resources/web/js/botAvatar.js` 存在并导出 `resolveBotAvatar` /
//      `syncPetAvatars`，支持 `auto | static | animated` 三种 mode，静态形象来自 petStaticUrl；
//   2. 旧入口 `renderBotAvatarNode` / `attachPetAvatar` / `js/petAvatar.js` 零残留；
//   3. 展示面只能经 `resolveBotAvatar` 取 Bot 头像：禁止在解析器外自建 `.bot-avatar-img`、
//      禁止直调 `petSheetUrl(` / `petStaticUrl(`、禁止写 `/pet/sheet.png` / `/pet/static.png` 字面量、
//      禁止第二套像素 SVG 渲染器 `renderBotAvatarSvg(`；
//   4. 关键展示面（会话窗头、会话列表行、Bot 胶囊、联系人 Bot 列表、转发选择/预览、
//      @ 提及芯片、用量面板）必须 import `botAvatar.js` 并调用 `resolveBotAvatar(`；
//   5. Bot 头像不回落首字母：解析器与提及/用量面不得出现 `bot-mention-avatar-fallback` /
//      首字块兜底；
//   6. 静态形象契约（引擎 + 插件）：BotStore / BotRoutes 放行并写回 `static.png`；
//      pet-creator 的 pet_sheet.py 必须产出 static.png、pet_apply.py 必须上传并回读它。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');

function parseRootArg(argv) {
  const arg = argv.find((a) => a.startsWith('--root='));
  return arg ? path.resolve(arg.slice('--root='.length)) : DEFAULT_ROOT;
}

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsFiles(full, out);
    else if (ent.isFile() && /\.(js|mjs)$/.test(ent.name)) out.push(full);
  }
  return out;
}

export function runBotAvatarAudit(rootDir = DEFAULT_ROOT) {
  const errors = [];
  const assert = (cond, msg) => { if (!cond) errors.push(msg); };
  const relPath = (p) => path.relative(rootDir, p).replace(/\\/g, '/');
  const read = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const exists = (rel) => fs.existsSync(path.join(rootDir, rel));

  const resolverRel = 'src/main/resources/web/js/botAvatar.js';
  const markRel = 'src/main/resources/web/js/botAvatarMark.js';
  const assetsRel = 'src/main/resources/web/js/petAssets.js';
  const specRel = 'design-language/references/frontend/dynamic-avatar-spec.md';

  // 1. 唯一解析器 + 规范正文存在性
  assert(exists(resolverRel), `缺少 Bot 头像唯一解析器 ${resolverRel}`);
  assert(exists(markRel), `缺少 Bot 身份标识渲染器 ${markRel}`);
  assert(exists(assetsRel), `缺少形象资产层 ${assetsRel}`);
  assert(exists(specRel), `缺少规范正文 ${specRel}`);
  assert(!exists('src/main/resources/web/js/petAvatar.js'), '旧入口 js/petAvatar.js 必须删除（统一走 botAvatar.js）');

  if (exists(resolverRel)) {
    const src = read(resolverRel);
    for (const sym of ['resolveBotAvatar', 'syncPetAvatars']) {
      assert(src.includes(`export function ${sym}`), `${resolverRel} 缺少导出 ${sym}`);
    }
    for (const mode of ["'static'", "'animated'", "'auto'"]) {
      assert(src.includes(mode), `${resolverRel} 必须支持 mode=${mode}`);
    }
    assert(src.includes('petStaticUrl'), `${resolverRel} 静态场景必须取静态形象（petStaticUrl）`);
    assert(src.includes('petSheetUrl'), `${resolverRel} 动态场景必须取动态精灵表（petSheetUrl）`);
    assert(src.includes('fetchBotPet'), `${resolverRel} 必须经 fetchBotPet 取声明（版本自愈）`);
    assert(src.includes('onSettled'), `${resolverRel} 必须提供 onSettled 落定回调（资料卡环样式挂点；2026-12-21 统一口径批）`);
  }
  if (exists(markRel)) {
    assert(read(markRel).includes('export function renderBotAvatarSvg'), `${markRel} 缺少 renderBotAvatarSvg`);
  }
  if (exists(assetsRel)) {
    const src = read(assetsRel);
    for (const sym of ['petStaticUrl', 'probePetStaticShared', 'fetchBotPet']) {
      assert(src.includes(`export function ${sym}`), `${assetsRel} 缺少导出 ${sym}`);
    }
    assert(/\/pet\/static\.png\?v=/.test(src), `${assetsRel} 必须拼 /pet/static.png?v=<updatedAt> 版本化地址`);
  }
  if (exists(specRel)) {
    const spec = read(specRel);
    for (const needle of ['动态头像', '静态形象', 'resolveBotAvatar', '展示面']) {
      assert(spec.includes(needle), `${specRel} 必须登记「${needle}」`);
    }
  }

  // 2/3/4/5. 前端 JS 扫描
  const jsRoot = path.join(rootDir, 'src', 'main', 'resources', 'web', 'js');
  const files = walkJsFiles(jsRoot);
  const allowedAssetFiles = new Set([relPath(path.join(jsRoot, 'petAssets.js'))]);
  const allowedResolverFiles = new Set([
    relPath(path.join(jsRoot, 'botAvatar.js')),
    relPath(path.join(jsRoot, 'botAvatarMark.js')),
  ]);
  // #5502（feat/session-window-parity-20261219）的实体头像组件 `components/entityAvatar.js`
  // 按跨分支对表约定登记为合规出口：谁后合入 feat/base 谁适配到唯一解析器 —— 它的
  // Bot 分支（renderBotEntityAvatar / renderBotEntityPill）只许薄封装 `resolveBotAvatar`，
  // 仍不得自建 `.bot-avatar-img` / 直调 petSheetUrl（不豁免自建面，仅豁免「有这个文件」）。
  // 当前分支树里尚无该文件时登记无副作用；它合入后此约束即生效。

  const mustUseResolver = new Map([
    ['src/main/resources/web/js/botMode.js', '会话窗头 / Bot 资料卡'],
    ['src/main/resources/web/js/messages.js', '会话列表行 / 群消息行'],
    ['src/main/resources/web/js/components/botIdentityPill.js', 'Bot 身份胶囊（回执卡 / 代发 footer 等）'],
    ['src/main/resources/web/js/components/entityAvatar.js', '实体头像组件 Bot 分支（#5502 对表：薄封装 resolveBotAvatar）'],
    ['src/main/resources/web/js/contacts.js', 'Bot 列表'],
    ['src/main/resources/web/js/forwardPicker.js', '转发按钮 / 转发下拉 / 目标选择'],
    ['src/main/resources/web/js/botComplete.js', '@ 补全下拉 / 输入框 @ 芯片'],
    ['src/main/resources/web/js/utils.js', '@ 提及芯片'],
    ['src/main/resources/web/js/usageDashboard.js', '用量面板按 Bot 拆分'],
  ]);

  for (const file of files) {
    const rel = relPath(file);
    const src = fs.readFileSync(file, 'utf8');

    // 旧入口零残留
    assert(!/\brenderBotAvatarNode\b/.test(src), `${rel}: 旧入口 renderBotAvatarNode 必须删除（改用 resolveBotAvatar）`);
    assert(!/\battachPetAvatar\b/.test(src), `${rel}: 旧入口 attachPetAvatar 必须删除（改用 resolveBotAvatar）`);
    assert(!/from\s+['"][^'"]*petAvatar\.js['"]/.test(src), `${rel}: 禁止再 import 已删除的 petAvatar.js`);
    // keepImgFallback 零残留（2026-12-21 统一口径批）：不得为保某个面的 <img> 契约而
    // 在「有形象」时回退上传图——那会造出资料卡与列表/群聊不同图的优先级反转。
    assert(!/\bkeepImgFallback\b/.test(src), `${rel}: keepImgFallback 已删除（有形象 ⇒ 形象赢；img 契约改走 onSettled 落定回调）`);

    // 展示面只能经解析器取头像
    if (!allowedResolverFiles.has(rel)) {
      assert(!/\brenderBotAvatarSvg\s*\(/.test(src), `${rel}: 禁止自画 Bot 身份标识（renderBotAvatarSvg 只在 ${markRel} / ${resolverRel}）`);
      assert(!/'bot-avatar-img'|"bot-avatar-img"/.test(src), `${rel}: 禁止自建 .bot-avatar-img，必须经 resolveBotAvatar`);
      if (!allowedAssetFiles.has(rel)) {
        assert(!/\bpetSheetUrl\s*\(|\bpetStaticUrl\s*\(/.test(src), `${rel}: 禁止绕过解析器直调 petSheetUrl / petStaticUrl`);
      }
      assert(!/bot-avatar-pet\b/.test(src), `${rel}: 禁止自建 .bot-avatar-pet 动态/静态形象节点，必须经 resolveBotAvatar`);
    }
    if (!allowedAssetFiles.has(rel) && !allowedResolverFiles.has(rel)) {
      assert(!/\/pet\/sheet\.png|\/pet\/static\.png/.test(src), `${rel}: 禁止手拼 pet 资源 URL 字面量（统一走 petAssets.js）`);
    }

    if (rel === resolverRel || rel === markRel || rel === 'src/main/resources/web/js/utils.js' || rel === 'src/main/resources/web/js/botComplete.js' || rel === 'src/main/resources/web/js/usageDashboard.js') {
      assert(!/\bbot-mention-avatar-fallback\b/.test(src), `${rel}: Bot 头像不回落首字母（去掉首字/首字母兜底）`);
      assert(!/\bbotInitialBlock\b/.test(src), `${rel}: Bot 头像不回落首字母块（去掉 botInitialBlock）`);
    }

    if (mustUseResolver.has(rel)) {
      assert(/from\s+['"][^'"]*botAvatar\.js['"]/.test(src), `${rel}: 必须 import { resolveBotAvatar } from botAvatar.js（${mustUseResolver.get(rel)}）`);
      assert(/\bresolveBotAvatar\s*\(/.test(src), `${rel}: 必须调用 resolveBotAvatar（${mustUseResolver.get(rel)}）`);
    }
  }

  // 6. 静态形象契约（引擎 + 插件）
  const botStoreRel = 'src/main/scala/nebflow/core/BotStore.scala';
  const botRoutesRel = 'src/main/scala/nebflow/gateway/BotRoutes.scala';
  if (exists(botStoreRel)) {
    const s = read(botStoreRel);
    assert(/ServedFiles[^\n]*"static\.png"/.test(s), `${botStoreRel}: ServedFiles 白名单必须含 static.png`);
    assert(s.includes('writeBotPetStatic'), `${botStoreRel}: 缺少静态形象写回腿 writeBotPetStatic`);
  } else {
    errors.push(`缺少 ${botStoreRel}`);
  }
  if (exists(botRoutesRel)) {
    const s = read(botRoutesRel);
    assert(/PUT\s*->\s*Root\s*\/\s*"bots"\s*\/\s*botId\s*\/\s*"pet"\s*\/\s*"static\.png"/.test(s),
      `${botRoutesRel}: 缺少 PUT /api/bots/:id/pet/static.png 路由`);
  } else {
    errors.push(`缺少 ${botRoutesRel}`);
  }
  const sheetPyRel = 'plugins/pet-creator/scripts/pet_sheet.py';
  const applyPyRel = 'plugins/pet-creator/scripts/pet_apply.py';
  if (exists(sheetPyRel)) {
    const s = read(sheetPyRel);
    assert(s.includes('static.png'), `${sheetPyRel}: 必须产出静态形象 static.png`);
  } else {
    errors.push(`缺少 ${sheetPyRel}`);
  }
  if (exists(applyPyRel)) {
    const s = read(applyPyRel);
    assert(s.includes('/pet/static.png'), `${applyPyRel}: apply 必须上传静态形象 /pet/static.png`);
    assert(s.includes('read_static'), `${applyPyRel}: apply 必须校验静态形象文件存在`);
  } else {
    errors.push(`缺少 ${applyPyRel}`);
  }

  return { ok: errors.length === 0, errors, checkedFiles: files.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootDir = parseRootArg(process.argv.slice(2));
  const res = runBotAvatarAudit(rootDir);
  if (!res.ok) {
    console.error(`[check-bot-avatar-source] FAILED (${res.errors.length} errors):`);
    for (const e of res.errors) console.error('  - ' + e);
    process.exit(1);
  }
  console.log(`[check-bot-avatar-source] PASS (scanned ${res.checkedFiles} JS files, 0 violations)`);
}
